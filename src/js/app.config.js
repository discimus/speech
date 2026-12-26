import {
    services,
    OUTPUT_DEFAULT_WAIT_SECONDS,
    OUTPUT_POLICY,
    PLAYBACK
} from "./app.services.js"
import { filterVoices } from "./app.voice-filter.js"
import {
    PARAGRAPH_CUE_STORAGE_KEY,
    READING_END_CUE_STORAGE_KEY
} from "./app.sound-cues.js"
import { SHORTCUT_ACTION, resolveShortcut } from "./app.shortcuts.js"
import {
    getVoiceSpeed,
    migrateLegacySpeed,
    readVoiceSettings,
    setVoiceSpeed,
    writeVoiceSettings
} from "./app.voice-settings.js"

const FOCUS_SPEAK_IDLE_MS = 5 * 60 * 1000
const FOCUS_SPEAK_IDLE_CHECK_MS = 15 * 1000
const FOCUS_SPEAK_ACTIVITY_KEY = 'speech_focus_speak_last_activity'
const OUTPUT_WAIT_SECONDS_OPTIONS = [5, 8, 15, 30, 60, 0]

function readStoredJson(key, fallback) {
    try {
        const value = JSON.parse(localStorage.getItem(key))
        return value === null || value === undefined ? fallback : value
    } catch {
        return fallback
    }
}

function readStoredReadingEndCue() {
    const stored = localStorage.getItem(READING_END_CUE_STORAGE_KEY)
    if (stored === 'true') return true
    if (stored === 'false') return false
    // Upgrading users who explicitly silenced paragraph cues should stay silent until
    // they choose to enable the new end-of-reading signal.
    return localStorage.getItem(PARAGRAPH_CUE_STORAGE_KEY) !== 'false'
}

function readStoredOutputPolicy() {
    const stored = localStorage.getItem('speech_output_policy')
    return Object.values(OUTPUT_POLICY).includes(stored) ? stored : OUTPUT_POLICY.NOTIFY
}

function readStoredOutputWaitSeconds() {
    const stored = localStorage.getItem('speech_output_wait_s')
    const seconds = stored === null ? NaN : Number(stored)
    return OUTPUT_WAIT_SECONDS_OPTIONS.includes(seconds) ? seconds : OUTPUT_DEFAULT_WAIT_SECONDS
}

const appConfig = {
    data() {
        return {
            selectedVoiceTags: JSON.parse(localStorage.getItem('speech_sel_tags')) || ['en-US', 'pt-BR'],
            voiceTags: [],
            voices: [],
            voice: null,
            voiceSelectionReady: false,
            voiceSettings: migrateLegacySpeed(readVoiceSettings()),
            speechContent: "",
            playbackProgress: null,
            buttonSpeechTextContent: "Paste and speech",
            statusMessage: "",
            theme: localStorage.getItem('speech_theme') || 'light',
            compact: localStorage.getItem('speech_compact') === 'true',
            ignoreLinks: localStorage.getItem('speech_ignore_links') !== 'false',
            favoriteTags: JSON.parse(localStorage.getItem('speech_fav_tags')) || [],
            favoriteVoices: JSON.parse(localStorage.getItem('speech_fav_voices')) || [],
            focusSpeak: localStorage.getItem('speech_focus_speak') === 'true',
            splitSegments: localStorage.getItem('speech_split_segments') !== 'false',
            paragraphCue: localStorage.getItem(PARAGRAPH_CUE_STORAGE_KEY) !== 'false',
            readingEndCue: readStoredReadingEndCue(),
            idleNoticeText: '',
            queueItems: [],
            queuePaused: false,
            queueFeedback: null,
            queuePanelOpen: false,
            isWideLayout: false,
            showShortcuts: false,
            settingsOpen: false,
            voiceListOpen: false,
            voiceFilter: '',
            languageListOpen: false,
            playbackState: PLAYBACK.IDLE,
            outputNotice: null,
            outputTarget: readStoredJson('speech_output_target', null),
            outputPolicy: readStoredOutputPolicy(),
            outputWaitSeconds: readStoredOutputWaitSeconds(),
            outputWaitOptions: OUTPUT_WAIT_SECONDS_OPTIONS,
            outputInfo: {
                supported: false,
                secureContext: false,
                deviceChangeSupported: false,
                permission: 'unknown',
                outputs: [],
                target: null,
                targetMatchId: null,
                targetStatus: { available: true, reason: 'no-target' }
            }
        }
    },
    async mounted() {
        // Content submitted for speech must never be persisted; drop drafts left by older versions.
        try {
            localStorage.removeItem('speech_draft')
            localStorage.removeItem('speech_queue_mode')
        } catch (e) {
            console.log(e)
        }
        services.useApp(this)
        this.applyTheme()
        this.applyCompact()
        this._initResponsiveLayout()
        this._initSoundCueAudio()
        this.applyFocusSpeak()
        window.addEventListener('focus', this._onWindowFocus)
        window.addEventListener('keydown', this._onKeyDown)
        this._initFocusSpeakIdle()
        await services.configVoicesAsync()
        this._migrateLegacyVoiceSpeed()
    },
    beforeUnmount() {
        if (typeof this._removeSoundCueUnlockListeners === 'function') {
            this._removeSoundCueUnlockListeners()
        }
        window.removeEventListener('focus', this._onWindowFocus)
        window.removeEventListener('keydown', this._onKeyDown)
        if (this._activityHandler) {
            for (const evt of this._activityEvents || []) {
                window.removeEventListener(evt, this._activityHandler)
            }
        }
        document.removeEventListener('visibilitychange', this._visibilityHandler)
        window.removeEventListener('pageshow', this._visibilityHandler)
        if (this._wideMedia) {
            if (typeof this._wideMedia.removeEventListener === 'function') {
                this._wideMedia.removeEventListener('change', this._onWideLayoutChange)
            } else if (typeof this._wideMedia.removeListener === 'function') {
                this._wideMedia.removeListener(this._onWideLayoutChange)
            }
        }
        document.body.classList.remove('queue-sheet-open')
        clearInterval(this._focusSpeakIdleInterval)
        clearTimeout(this._noticeTimer)
        clearTimeout(this._queueFeedbackTimer)
        services.dispose()
    },
    computed: {
        selectedOutputId: {
            get() {
                if (this.outputInfo.targetMatchId) return this.outputInfo.targetMatchId
                return this.outputTarget ? '__missing__' : ''
            },
            set(deviceId) {
                this.selectOutputTarget(deviceId)
            }
        },
        outputStatusText() {
            const info = this.outputInfo
            if (!info.target) return ''
            switch (info.targetStatus.reason) {
                case 'ok':
                    return 'Dispositivo encontrado e definido como saída padrão.'
                case 'missing':
                    return 'Dispositivo não encontrado. A reprodução aguardará ele aparecer.'
                case 'not-default':
                    return 'Dispositivo encontrado, mas não é a saída padrão do sistema.'
                case 'unverified':
                    return 'Não foi possível verificar o dispositivo: libere o acesso para identificá-lo.'
                default:
                    return ''
            }
        },
        outputNoticeIcon() {
            const icons = {
                waiting: 'bluetooth_searching',
                timeout: 'warning',
                fallback: 'volume_up',
                cancelled: 'cancel',
                error: 'error'
            }
            return this.outputNotice ? icons[this.outputNotice.kind] || 'info' : 'info'
        },
        speed: {
            get() {
                return getVoiceSpeed(this.voiceSettings, this.voice ? this.voice.name : null)
            },
            set(value) {
                const voiceName = this.voice ? this.voice.name : null
                if (!voiceName) return
                const next = setVoiceSpeed(this.voiceSettings, voiceName, value)
                this.voiceSettings = next
                writeVoiceSettings(next)
            }
        },
        filteredVoices() {
            return filterVoices(this.sortedVoices, this.voiceFilter, lang => this.getLangGroupName(lang))
        },
        sortedVoices() {
            return services.sortVoicesByFavorite(this.voices, this.favoriteVoices)
        },
        wordCount() {
            const trimmed = this.speechContent.trim()
            return trimmed.length === 0 ? 0 : trimmed.split(/\s+/).length
        },
        listenDuration() {
            if (this.wordCount === 0) return ''
            // Typical speech rate of about 150 words per minute, scaled by the current speed.
            const seconds = Math.round(this.wordCount / (150 * this.speed) * 60)
            if (seconds < 60) return '~' + Math.max(seconds, 1) + ' s'
            return '~' + Math.round(seconds / 60) + ' min'
        },
        progressLabel() {
            const p = this.playbackProgress
            return p ? 'trecho ' + p.current + ' de ' + p.total : ''
        },
        progressPercent() {
            const p = this.playbackProgress
            return p ? Math.round((p.current - 1) / p.total * 100) : 0
        },
        playbackStatus() {
            if (this.statusMessage === 'On') {
                return { text: this.progressLabel ? 'Reproduzindo · ' + this.progressLabel : 'Reproduzindo', tone: 'active' }
            }
            if (this.queuePaused && this.queuePendingCount > 0 && this.playbackState === 'idle') {
                return { text: 'Fila pausada', tone: 'warning' }
            }
            switch (this.playbackState) {
                case 'probing': return { text: 'Verificando saída', tone: 'warning' }
                case 'waiting': return { text: 'Aguardando dispositivo de saída', tone: 'warning' }
                case 'blocked': return { text: 'Bloqueado: escolha uma ação', tone: 'danger' }
                case 'paused': return { text: 'Leitura pausada', tone: 'warning' }
                case 'retrying': return { text: 'Tentando novamente…', tone: 'warning' }
                default: return { text: 'Pronto', tone: 'idle' }
            }
        },
        canReplayCurrent() {
            return this.statusMessage === 'On'
        },
        queueRemainingCount() {
            return this.queueItems.filter(item => item.status === 'pending' || item.status === 'speaking').length
        },
        queuePendingCount() {
            return this.queueItems.filter(item => item.status === 'pending').length
        },
        queueSummaryText() {
            if (this.queuePaused) {
                return this.queuePendingCount > 0 || this.queueRemainingCount > 0
                    ? 'pausada · ' + this.queueRemainingCount + ' na fila'
                    : 'pausada'
            }
            return this.queueRemainingCount > 0 ? this.queueRemainingCount + ' na fila' : 'finalizada'
        },
        queueClearableCount() {
            return this.queueItems.filter(item => item.status === 'pending' || item.status === 'error').length
        },
        activeQueueItemId() {
            const active = this.queueItems.find(item => item.status === 'speaking')
            return active ? active.id : null
        },
        queueSheetOpen() {
            return this.queuePanelOpen && !this.isWideLayout
        },
        hasText() {
            return this.speechContent.trim().length > 0
        },
        canPaste() {
            return this.buttonSpeechTextContent.toLowerCase().includes('paste')
        },
        canSubmit() {
            return this.hasText || this.canPaste
        },
        isPlaying() {
            return this.statusMessage === 'On' ||
                ['probing', 'waiting', 'paused', 'blocked', 'retrying'].includes(this.playbackState) ||
                this.queueItems.some(item => item.status === 'speaking') ||
                (this.queuePaused && this.queuePendingCount > 0)
        },
        transportVisible() {
            return this.isPlaying || this.queueRemainingCount > 0
        },
        queuePauseAction() {
            if (!this.isPlaying && this.queueRemainingCount === 0) return null
            if (this.queuePaused) {
                return {
                    icon: 'play_arrow',
                    label: 'Retomar',
                    title: 'Retomar a leitura e a fila',
                    disabled: false,
                    accent: true
                }
            }
            return {
                icon: 'pause',
                label: 'Pausar',
                title: 'Pausar a leitura e manter a fila',
                disabled: false,
                accent: false
            }
        },
        stopAction() {
            const many = this.queueRemainingCount > 1
            return {
                icon: 'stop',
                label: many ? 'Parar tudo' : 'Parar',
                title: many ? 'Interromper a leitura e limpar a fila' : 'Interromper a leitura'
            }
        }
    },
    watch: {
        queueSheetOpen(val) {
            if (typeof document !== 'undefined' && document.body) {
                document.body.classList.toggle('queue-sheet-open', val)
            }
            if (val && typeof this._scrollQueueItemIntoView === 'function') {
                this._scrollQueueItemIntoView(this.activeQueueItemId)
            }
        },
        activeQueueItemId(val) {
            if (!val || typeof this._scrollQueueItemIntoView !== 'function') return
            this._scrollQueueItemIntoView(val)
        },
        voiceListOpen(val) {
            if (!val) this.voiceFilter = ''
        },
        ignoreLinks(val) {
            localStorage.setItem('speech_ignore_links', val)
        },
        paragraphCue(val) {
            localStorage.setItem(PARAGRAPH_CUE_STORAGE_KEY, String(val))
            if (!val) services.stopParagraphCue()
        },
        readingEndCue(val) {
            localStorage.setItem(READING_END_CUE_STORAGE_KEY, String(val))
            if (!val) services.stopReadingEndCue()
        },
        outputPolicy(val) {
            localStorage.setItem('speech_output_policy', val)
        },
        outputWaitSeconds(val) {
            localStorage.setItem('speech_output_wait_s', val)
        },
        voice(val) {
            if (!this.voiceSelectionReady) return
            localStorage.setItem('speech_voice', val ? val.name : '')
            this._migrateLegacyVoiceSpeed()
        },
        statusMessage(val) {
            if (val !== 'On' || this.focusSpeak) return
            this._schedulePauseFocus()
        }
    },
    methods: {
        _migrateLegacyVoiceSpeed() {
            const next = migrateLegacySpeed(this.voiceSettings, this.voice ? this.voice.name : null)
            if (next !== this.voiceSettings) this.voiceSettings = next
        },
        async speakNow() {
            const useCurrentContent = this.hasText && !services.isClipboardSpeechContentUnchanged()
            const result = useCurrentContent
                ? services.speakCurrentContent({ enqueue: false })
                : await services.speechAsync({ enqueue: false })
            this._handleQueueResult(result)
        },
        markSpeechContentEdited() {
            services.markSpeechContentEdited()
        },
        async enqueueText() {
            const useCurrentContent = this.hasText && !services.isClipboardSpeechContentUnchanged()
            const result = useCurrentContent
                ? services.speakCurrentContent({ enqueue: true })
                : await services.speechAsync({ enqueue: true })
            this._handleQueueResult(result)
        },
        replayCurrent() {
            if (!services.replayCurrentSpeech()) return
            this.showQueueFeedback('Repetindo desde o início.', 'info')
        },
        stop() {
            services.abort()
        },
        _handleQueueResult(result) {
            if (!result || typeof result.ok !== 'boolean') return
            if (result.ok) {
                if (result.batch) {
                    let message = result.started
                        ? (result.added === 1 ? 'Reproduzindo o trecho.' : `${result.added} trechos adicionados — reproduzindo o primeiro.`)
                        : (result.added === 1 ? 'Trecho adicionado à fila.' : `${result.added} trechos adicionados à fila.`)
                    if (result.duplicates > 0) {
                        message += ` ${result.duplicates} duplicado(s) ignorado(s).`
                    }
                    this.showQueueFeedback(message, 'success')
                    return
                }
                this.showQueueFeedback(
                    result.started ? 'Reproduzindo o texto.' : 'Texto adicionado à fila.',
                    'success'
                )
                return
            }
            if (result.reason === 'duplicate') {
                if (result.batch) {
                    this.showQueueFeedback(
                        `${result.duplicates} trecho(s) já estavam na fila; nada novo adicionado.`,
                        'warning'
                    )
                    return
                }
                const messages = {
                    speaking: 'Este texto já está sendo lido.',
                    pending: 'Este texto já está na fila.',
                    error: 'Este texto já está na fila, mas falhou — tente novamente ou remova.'
                }
                this.showQueueFeedback(messages[result.status] || messages.pending, 'warning')
            }
        },
        showQueueFeedback(message, kind = 'info') {
            clearTimeout(this._queueFeedbackTimer)
            this.queueFeedback = { message, kind }
            this._queueFeedbackTimer = setTimeout(() => {
                this.queueFeedback = null
            }, 3500)
        },
        removeQueueItem(item) {
            services.removeQueuedContent(item.id)
        },
        retryQueueItem(item) {
            if (services.retryQueuedContent(item.id)) services.dismissOutputNotice()
        },
        retryFailedSpeech() {
            if (!services.retryLastFailedSpeech()) return
            services.dismissOutputNotice()
        },
        rewindQueueItem(item) {
            const result = services.rewindQueuedContent(item.id)
            if (!result || typeof result.ok !== 'boolean') return
            if (result.ok) {
                const message = result.started
                    ? 'Execução voltou para: ' + this.previewQueueText(item.text)
                    : 'Execução rebobinada — retome a fila para continuar.'
                this.showQueueFeedback(message, result.started ? 'info' : 'warning')
            }
        },
        toggleQueuePause() {
            if (this.queuePaused) {
                if (services.resumeQueuedContent()) this.showQueueFeedback('Leitura retomada.', 'info')
                return
            }
            if (services.pauseQueuedContent()) {
                this.showQueueFeedback('Leitura pausada — o trecho atual será repetido do início.', 'info')
            }
        },
        clearQueued() {
            services.clearQueuedContent()
        },
        previewQueueText(text) {
            const clean = String(text || '').replace(/\s+/g, ' ').trim()
            return clean.length > 140 ? `${clean.slice(0, 137)}…` : clean
        },
        _scrollQueueItemIntoView(id) {
            if (!id || typeof this.$nextTick !== 'function') return
            this.$nextTick(() => {
                const list = this.$refs && this.$refs.queueList
                if (!list || typeof list.querySelector !== 'function') return
                const item = list.querySelector(`[data-queue-id="${id}"]`)
                if (!item || typeof item.getBoundingClientRect !== 'function') return
                const listRect = list.getBoundingClientRect()
                if (listRect.height === 0) return
                const itemRect = item.getBoundingClientRect()
                const padding = 8
                const above = itemRect.top < listRect.top + padding
                const below = itemRect.bottom > listRect.bottom - padding
                if (!above && !below) return
                const targetTop = above
                    ? list.scrollTop + (itemRect.top - listRect.top) - padding
                    : list.scrollTop + (itemRect.bottom - listRect.bottom) + padding
                const reducedMotion = typeof window !== 'undefined' &&
                    typeof window.matchMedia === 'function' &&
                    window.matchMedia('(prefers-reduced-motion: reduce)').matches
                const top = Math.max(0, targetTop)
                if (typeof list.scrollTo === 'function') {
                    list.scrollTo({ top, behavior: reducedMotion ? 'auto' : 'smooth' })
                } else {
                    list.scrollTop = top
                }
            })
        },
        _initResponsiveLayout() {
            if (typeof window.matchMedia !== 'function') {
                this.isWideLayout = true
                return
            }
            this._wideMedia = window.matchMedia('(min-width: 1024px)')
            this._onWideLayoutChange = () => {
                this.isWideLayout = this._wideMedia.matches
                if (this.isWideLayout) {
                    this.queuePanelOpen = false
                }
            }
            this.isWideLayout = this._wideMedia.matches
            if (typeof this._wideMedia.addEventListener === 'function') {
                this._wideMedia.addEventListener('change', this._onWideLayoutChange)
            } else if (typeof this._wideMedia.addListener === 'function') {
                this._wideMedia.addListener(this._onWideLayoutChange)
            }
        },
        openQueuePanel() {
            if (this.isWideLayout) return
            this.queuePanelOpen = true
            this.$nextTick(() => {
                if (this.$refs.queuePanelClose) this.$refs.queuePanelClose.focus()
            })
        },
        closeQueuePanel() {
            if (!this.queuePanelOpen) return
            this.queuePanelOpen = false
            this.$nextTick(() => {
                if (this.$refs.queueToggleButton) this.$refs.queueToggleButton.focus()
            })
        },
        _trapQueuePanelFocus(e) {
            const panel = this.$refs.queuePanel
            if (!panel) return
            const focusable = Array.from(panel.querySelectorAll(
                'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
            )).filter(el => el.offsetParent !== null)
            if (focusable.length === 0) {
                e.preventDefault()
                return
            }
            const first = focusable[0]
            const last = focusable[focusable.length - 1]
            if (e.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) {
                e.preventDefault()
                last.focus()
            } else if (!e.shiftKey && (document.activeElement === last || !panel.contains(document.activeElement))) {
                e.preventDefault()
                first.focus()
            }
        },
        queueItemIcon(item) {
            switch (item.status) {
                case 'speaking': return 'graphic_eq'
                case 'done': return 'check_circle'
                case 'error': return 'error'
                default: return 'schedule'
            }
        },
        queueItemStatusLabel(item) {
            if (item.status === 'speaking') {
                if (this.playbackState === 'paused') {
                    return this.progressLabel ? 'Pausado · ' + this.progressLabel : 'Pausado'
                }
                if (this.playbackState === 'waiting') return 'Aguardando dispositivo de saída'
                if (this.playbackState === 'blocked') return 'Bloqueado — escolha uma opção'
                if (this.playbackState === 'retrying') return 'Tentando novamente…'
                if (this.playbackState === 'probing') return 'Verificando saída'
                return this.progressLabel ? 'Reproduzindo · ' + this.progressLabel : 'Reproduzindo agora'
            }
            if (item.status === 'pending') return this.queuePaused ? 'Aguardando — fila pausada' : 'Aguardando na fila'
            if (item.status === 'error') {
                if (item.error === 'cancelled') return 'Interrompido'
                if (item.error === 'recovery-exhausted') return 'Falhou: saída de áudio indisponível'
                return 'Falhou'
            }
            return 'Concluído'
        },
        async enableOutputAccess() {
            await services.requestOutputAccess()
        },
        selectOutputTarget(deviceId) {
            const output = this.outputInfo.outputs.find(o => o.deviceId === deviceId)
            this.outputTarget = output
                ? { deviceId: output.deviceId, label: output.label, groupId: output.groupId }
                : null
            if (this.outputTarget) {
                localStorage.setItem('speech_output_target', JSON.stringify(this.outputTarget))
            } else {
                localStorage.removeItem('speech_output_target')
            }
            services.setOutputTarget(this.outputTarget)
        },
        playOnDefaultOutput() {
            services.playOnDefaultOutput()
        },
        dismissOutputNotice() {
            services.dismissOutputNotice()
        },
        formatOutputWait(seconds) {
            return seconds === 0 ? 'Sem limite' : `${seconds} s`
        },
        async handleTagVoiceClick(tag) {
            await services.updateLanguageListBySelectedTag(tag)
        },
        toggleFavoriteTag(tag) {
            const i = this.favoriteTags.indexOf(tag)
            if (i >= 0) {
                this.favoriteTags.splice(i, 1)
            } else {
                this.favoriteTags.push(tag)
            }
            localStorage.setItem('speech_fav_tags', JSON.stringify(this.favoriteTags))
            this.voiceTags = services.sortTagsByFavorite(this.voiceTags, this.favoriteTags)
        },
        toggleFavoriteVoice(voiceName) {
            const i = this.favoriteVoices.indexOf(voiceName)
            if (i >= 0) {
                this.favoriteVoices.splice(i, 1)
            } else {
                this.favoriteVoices.push(voiceName)
            }
            localStorage.setItem('speech_fav_voices', JSON.stringify(this.favoriteVoices))
        },
        isFavoriteVoice(voiceName) {
            return this.favoriteVoices.includes(voiceName)
        },
        isFavoriteTag(tag) {
            return this.favoriteTags.includes(tag)
        },
        getFavoritedVoices() {
            return this.voices.filter(v => this.favoriteVoices.includes(v.name))
        },
        selectVoice(voice) {
            const currentName = this.voice ? this.voice.name : null
            const nextName = voice ? voice.name : null
            this.voice = voice
            if (nextName && nextName !== currentName && this.statusMessage === 'On') {
                services.replayCurrentChunk()
            }
        },
        getLangGroupName(lang) {
            const base = lang.split(/[-_]/)[0].toLowerCase()
            const names = {
                en: 'Inglês', pt: 'Português', es: 'Espanhol', fr: 'Francês',
                it: 'Italiano', de: 'Alemão', ja: 'Japonês', ko: 'Coreano',
                zh: 'Chinês', ru: 'Russo', nl: 'Holandês', pl: 'Polonês',
                tr: 'Turco', ar: 'Árabe', hi: 'Hindi', th: 'Tailandês',
                sv: 'Sueco', da: 'Dinamarquês', fi: 'Finlandês', no: 'Norueguês',
                cs: 'Tcheco', hu: 'Húngaro', ro: 'Romeno', sk: 'Eslovaco',
                uk: 'Ucraniano', id: 'Indonésio', ms: 'Malaio', vi: 'Vietnamita',
                he: 'Hebraico', el: 'Grego', ca: 'Catalão'
            }
            return names[base] || base.toUpperCase()
        },
        getGroupedVoiceTags() {
            const groups = {}
            for (const tag of this.voiceTags) {
                const base = tag.split(/[-_]/)[0].toLowerCase()
                if (!groups[base]) groups[base] = { name: this.getLangGroupName(tag), tags: [] }
                groups[base].tags.push(tag)
            }
            return Object.values(groups)
        },
        toggleTheme() {
            this.theme = this.theme === 'light' ? 'dark' : 'light'
            localStorage.setItem('speech_theme', this.theme)
            this.applyTheme()
        },
        applyTheme() {
            if (this.theme === 'dark') {
                document.documentElement.classList.add('dark')
            } else {
                document.documentElement.classList.remove('dark')
            }
        },
        toggleCompact() {
            this.compact = !this.compact
            localStorage.setItem('speech_compact', this.compact)
            this.applyCompact()
        },
        toggleIgnoreLinks() {
            this.ignoreLinks = !this.ignoreLinks
            localStorage.setItem('speech_ignore_links', this.ignoreLinks)
        },
        applyCompact() {
            if (this.compact) {
                document.documentElement.classList.add('compact')
            } else {
                document.documentElement.classList.remove('compact')
            }
        },
        toggleFocusSpeak() {
            this.focusSpeak = !this.focusSpeak
            localStorage.setItem('speech_focus_speak', this.focusSpeak)
            this.applyFocusSpeak()
            if (this.focusSpeak) {
                this._markUserActivity(true)
            } else {
                this._clearIdleNotice()
            }
        },
        applyFocusSpeak() {
            // just stores the flag; the listener checks it at runtime
        },
        toggleSplitSegments() {
            this.splitSegments = !this.splitSegments
            localStorage.setItem('speech_split_segments', this.splitSegments)
        },
        toggleParagraphCue() {
            this.paragraphCue = !this.paragraphCue
            localStorage.setItem(PARAGRAPH_CUE_STORAGE_KEY, String(this.paragraphCue))
            if (!this.paragraphCue) services.stopParagraphCue()
        },
        toggleReadingEndCue() {
            this.readingEndCue = !this.readingEndCue
            localStorage.setItem(READING_END_CUE_STORAGE_KEY, String(this.readingEndCue))
            if (!this.readingEndCue) services.stopReadingEndCue()
        },
        async previewParagraphCue() {
            await services.previewParagraphCue()
        },
        async previewReadingEndCue() {
            await services.previewReadingEndCue()
        },
        _initSoundCueAudio() {
            // Keep listening so a context suspended later by the OS can be resumed on
            // the next interaction, not only on the first one after loading the page.
            this._soundCueUnlockEvents = ['pointerdown', 'keydown', 'touchstart']
            this._soundCueUnlockHandler = () => {
                services.unlockSoundCues().catch(() => { })
            }
            for (const evt of this._soundCueUnlockEvents) {
                window.addEventListener(evt, this._soundCueUnlockHandler, { capture: true, passive: true })
            }
        },
        _removeSoundCueUnlockListeners() {
            if (!this._soundCueUnlockHandler) return
            for (const evt of this._soundCueUnlockEvents || []) {
                window.removeEventListener(evt, this._soundCueUnlockHandler, { capture: true })
            }
            this._soundCueUnlockHandler = null
        },
        _clearIdleNotice() {
            clearTimeout(this._noticeTimer)
            this._noticeTimer = null
            this.idleNoticeText = ''
        },
        _showIdleNotice(message) {
            this.idleNoticeText = message
            clearTimeout(this._noticeTimer)
            this._noticeTimer = setTimeout(() => { this.idleNoticeText = '' }, 5000)
        },
        _initFocusSpeakIdle() {
            this._noticeTimer = null
            this._lastActivityWrite = 0
            this._activityEvents = ['pointerdown', 'keydown', 'input', 'touchstart', 'wheel']
            this._activityHandler = () => this._markUserActivity()
            for (const evt of this._activityEvents) {
                window.addEventListener(evt, this._activityHandler, { passive: true })
            }

            this._visibilityHandler = () => {
                if (document.visibilityState === 'visible') this._checkFocusSpeakIdle()
            }
            document.addEventListener('visibilitychange', this._visibilityHandler)
            window.addEventListener('pageshow', this._visibilityHandler)

            // A single long timeout gets throttled/delayed on background tabs and
            // across sleep, so re-check the persisted timestamp regularly instead.
            clearInterval(this._focusSpeakIdleInterval)
            this._focusSpeakIdleInterval = setInterval(
                () => this._checkFocusSpeakIdle(),
                FOCUS_SPEAK_IDLE_CHECK_MS
            )

            // Check the previous session's timestamp before marking this load as activity.
            this._checkFocusSpeakIdle()
            this._markUserActivity(true)
        },
        notifySpeechActivity() {
            this._markUserActivity(true)
        },
        _markUserActivity(force = false) {
            const now = Date.now()
            if (force || now - this._lastActivityWrite > 2000) {
                localStorage.setItem(FOCUS_SPEAK_ACTIVITY_KEY, String(now))
                this._lastActivityWrite = now
            }
        },
        _lastActivityAt() {
            return Number(localStorage.getItem(FOCUS_SPEAK_ACTIVITY_KEY)) || 0
        },
        _checkFocusSpeakIdle() {
            if (!this.focusSpeak) return
            // Speaking counts as usage and must not turn auto-speak off mid-playback.
            if (services.isSpeechActive()) {
                this._markUserActivity(true)
                return
            }
            const last = this._lastActivityAt()
            if (last > 0 && Date.now() - last >= FOCUS_SPEAK_IDLE_MS) {
                this._disableFocusSpeakByIdle()
            }
        },
        _disableFocusSpeakByIdle() {
            if (!this.focusSpeak) return
            this.focusSpeak = false
            localStorage.setItem('speech_focus_speak', 'false')
            this.applyFocusSpeak()
            // Automatic idle shutdown starts a fresh session: drop the queued content,
            // unchanged clipboard-injected text (keeping typed/edited text), and any
            // clipboard read still pending. Manual toggling preserves both.
            services.clearAllQueuedContent()
            services.clearClipboardSpeechContentIfUnchanged()
            services.invalidateFocusClipboard()
            this._showIdleNotice('Ler ao focar foi desativado após 5 min sem interação')
        },
        _onKeyDown(e) {
            const shortcut = resolveShortcut(e, {
                queueSheetOpen: this.queueSheetOpen,
                showShortcuts: this.showShortcuts,
                voiceListOpen: this.voiceListOpen,
                languageListOpen: this.languageListOpen,
                settingsOpen: this.settingsOpen,
                isPlaying: this.isPlaying,
                hasText: this.hasText,
                canPaste: this.canPaste,
                queueRemainingCount: this.queueRemainingCount
            })
            if (!shortcut) return
            if (shortcut.preventDefault) e.preventDefault()

            switch (shortcut.action) {
                case SHORTCUT_ACTION.CLOSE_QUEUE_PANEL:
                    this.closeQueuePanel()
                    return
                case SHORTCUT_ACTION.TRAP_QUEUE_FOCUS:
                    this._trapQueuePanelFocus(e)
                    return
                case SHORTCUT_ACTION.CLOSE_VOICE_LIST:
                    this.voiceListOpen = false
                    return
                case SHORTCUT_ACTION.CLOSE_LANGUAGE_LIST:
                    this.languageListOpen = false
                    return
                case SHORTCUT_ACTION.CLOSE_SETTINGS:
                    this.settingsOpen = false
                    return
                case SHORTCUT_ACTION.CLOSE_SHORTCUTS:
                    this.showShortcuts = false
                    return
                case SHORTCUT_ACTION.SPEAK_NOW:
                    this.speakNow()
                    return
                case SHORTCUT_ACTION.TOGGLE_PAUSE:
                    this.toggleQueuePause()
                    return
                case SHORTCUT_ACTION.ADD_TO_QUEUE:
                    this.enqueueText()
                    return
                case SHORTCUT_ACTION.TOGGLE_SHORTCUTS:
                    this.toggleShortcutsModal()
                    return
                case SHORTCUT_ACTION.STOP:
                    this.stop()
                    return
                case SHORTCUT_ACTION.TOGGLE_FOCUS_SPEAK:
                    this.toggleFocusSpeak()
                    return
            }
        },
        openVoiceList() {
            this.voiceListOpen = true
            this.$nextTick(() => {
                if (this.$refs.voiceSearch) this.$refs.voiceSearch.focus()
            })
        },
        chooseFirstFilteredVoice() {
            if (this.filteredVoices.length > 0) this.chooseVoice(this.filteredVoices[0])
        },
        openLanguageList() {
            this.languageListOpen = true
        },
        closeLanguageList() {
            this.languageListOpen = false
        },
        closeVoiceList() {
            this.voiceListOpen = false
        },
        chooseVoice(voice) {
            this.selectVoice(voice)
        },
        toggleSettings() {
            this.settingsOpen = !this.settingsOpen
        },
        closeSettings() {
            this.settingsOpen = false
        },
        toggleShortcutsModal() {
            this.showShortcuts = !this.showShortcuts
        },
        _hasOpenOverlay() {
            return Boolean(this.showShortcuts || this.voiceListOpen || this.languageListOpen ||
                this.settingsOpen || this.queueSheetOpen)
        },
        _focusSpeakNowButton() {
            const button = this.$refs && this.$refs.speakNowButton
            if (!button || button.disabled || typeof button.focus !== 'function') return false
            button.focus({ preventScroll: true })
            return true
        },
        _focusPauseButton() {
            if (this.focusSpeak || this._hasOpenOverlay()) return false
            const button = this.$refs && this.$refs.pauseResumeButton
            if (!button || button.disabled || typeof button.focus !== 'function') return false
            button.focus({ preventScroll: true })
            return true
        },
        _schedulePauseFocus() {
            if (this.focusSpeak) return
            if (typeof this.$nextTick === 'function') {
                this.$nextTick(() => this._focusPauseButton())
            } else {
                this._focusPauseButton()
            }
        },
        _onWindowFocus() {
            if (this.focusSpeak) {
                this._markUserActivity(true)
                services.speakFromClipboard()
                return
            }
            if (this._hasOpenOverlay()) return
            if (this.isPlaying || this.queueRemainingCount > 0) {
                this._focusPauseButton()
                return
            }
            this._focusSpeakNowButton()
        },
        getFlagEmoji(countryCode) {
            const codePoints = countryCode
                .toUpperCase()
                .split('')
                .map(ch => 127397 + ch.charCodeAt(0))
            return String.fromCodePoint(...codePoints)
        },
        getFlagByLang(lang) {
            if (!lang) return ''
            const parts = lang.split(/[-_]/)
            if (parts.length > 1) {
                const country = parts[parts.length - 1].toUpperCase()
                if (country.length === 2 && /^[A-Z]{2}$/.test(country)) {
                    return this.getFlagEmoji(country)
                }
            }
            const fallback = {
                en: '\u{1F1FA}\u{1F1F8}',
                pt: '\u{1F1F5}\u{1F1F9}',
                es: '\u{1F1EA}\u{1F1F8}',
                fr: '\u{1F1EB}\u{1F1F7}',
                it: '\u{1F1EE}\u{1F1F9}',
                de: '\u{1F1E9}\u{1F1EA}',
                ja: '\u{1F1EF}\u{1F1F5}',
                ko: '\u{1F1F0}\u{1F1F7}',
                zh: '\u{1F1E8}\u{1F1F3}',
                ru: '\u{1F1F7}\u{1F1FA}',
                nl: '\u{1F1F3}\u{1F1F1}',
                pl: '\u{1F1F5}\u{1F1F1}',
                tr: '\u{1F1F9}\u{1F1F7}',
                ar: '\u{1F1F8}\u{1F1E6}',
                hi: '\u{1F1EE}\u{1F1F3}',
                th: '\u{1F1F9}\u{1F1ED}',
                sv: '\u{1F1F8}\u{1F1EA}',
                da: '\u{1F1E9}\u{1F1F0}',
                fi: '\u{1F1EB}\u{1F1EE}',
                no: '\u{1F1F3}\u{1F1F4}',
                cs: '\u{1F1E8}\u{1F1FF}',
                hu: '\u{1F1ED}\u{1F1FA}',
                ro: '\u{1F1F7}\u{1F1F4}',
                sk: '\u{1F1F8}\u{1F1F0}',
                uk: '\u{1F1FA}\u{1F1E6}',
                id: '\u{1F1EE}\u{1F1E9}',
                ms: '\u{1F1F2}\u{1F1FE}',
                vi: '\u{1F1FB}\u{1F1F3}',
                he: '\u{1F1EE}\u{1F1F1}',
                el: '\u{1F1EC}\u{1F1F7}',
                ca: '\u{1F1E8}\u{1F1E6}'
            }
            const langLower = (parts[0] || '').toLowerCase()
            return fallback[langLower] || ''
        }
    }
}

export { appConfig }
