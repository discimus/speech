import { AUDIO_PROBE, AUDIO_WAIT_REASON, createAudioOutputMonitor } from "./app.audio-output.js"
import { splitSpeechChunks } from "./app.speech-chunker.js"
import { OUTPUT_DEFAULT_WAIT_SECONDS, OUTPUT_POLICY, PLAYBACK } from "./app.constants.js"
import { normalizeSpeechContent } from "./app.text.js"
import { segmentTextForSpeech } from "./app.text-segmenter.js"
import { stripLinksForSpeech } from "./app.links.js"
import { contentQueue, createContentFingerprint } from "./app.content-queue.js"
import { soundCues } from "./app.sound-cues.js"

function speechPartsFor(app, rawText) {
    let text = String(rawText ?? "")
    if (!app || app.ignoreLinks !== false) {
        text = stripLinksForSpeech(text)
    }
    if (!app || !app.splitSegments) return [text]
    return segmentTextForSpeech(text)
}

function wantsQueue(app, options) {
    if (options && typeof options.enqueue === "boolean") return options.enqueue
    return Boolean(app && app.queueMode)
}

function enqueueSpeechParts(parts) {
    if (!parts || parts.length === 0) return { ok: false, reason: "empty" }
    if (parts.length === 1) return contentQueue.enqueue(parts[0])

    const added = []
    const duplicates = []
    for (const part of parts) {
        const result = contentQueue.enqueue(part)
        if (result && result.ok) {
            added.push(result)
        } else if (result && result.reason === "duplicate") {
            duplicates.push(result)
        }
    }

    if (added.length === 0) {
        const first = duplicates[0]
        if (first) {
            return {
                ok: false,
                reason: "duplicate",
                status: first.status,
                item: first.item,
                batch: true,
                added: 0,
                duplicates: duplicates.length,
                total: parts.length
            }
        }
        return { ok: false, reason: "empty" }
    }

    return {
        ok: true,
        batch: true,
        started: added.some(result => result.started),
        item: added[0].item,
        items: added.map(result => result.item),
        added: added.length,
        duplicates: duplicates.length,
        total: parts.length
    }
}

function sortTagsByFavorite(tags, favoriteTags) {
    const favs = tags.filter(t => favoriteTags.includes(t)).sort()
    const rest = tags.filter(t => !favoriteTags.includes(t)).sort()
    return [...favs, ...rest]
}

function sortVoicesByFavorite(voices, favoriteVoices) {
    const favs = voices.filter(v => favoriteVoices.includes(v.name))
    const rest = voices.filter(v => !favoriteVoices.includes(v.name))
    favs.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    rest.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    return [...favs, ...rest]
}

function buildVoiceList(allVoices, selectedTags, favoriteVoices) {
    const selected = allVoices.filter(v => selectedTags.includes(v.lang))
    const favs = allVoices.filter(v => favoriteVoices.includes(v.name) && !selectedTags.includes(v.lang))
    return sortVoicesByFavorite([...selected, ...favs], favoriteVoices)
}

function restoreSavedVoice(self, allVoices) {
    const savedName = localStorage.getItem('speech_voice')
    if (!savedName) return null

    const saved = allVoices.find(v => v.name === savedName)
    if (!saved) return null

    if (self.selectedVoiceTags && !self.selectedVoiceTags.includes(saved.lang)) {
        self.selectedVoiceTags.push(saved.lang)
        localStorage.setItem('speech_sel_tags', JSON.stringify(self.selectedVoiceTags))
    }

    return saved
}

function pickPreferredVoice(self, voices, savedVoice) {
    if (savedVoice) {
        const match = voices.find(v => v.name === savedVoice.name)
        if (match) return match
    }

    if (self.voice && voices.some(v => v.name === self.voice.name)) {
        return voices.find(v => v.name === self.voice.name)
    }

    return voices[0] || null
}

const SPEECH_CANCEL_SETTLE_MS = 100
const SPEECH_MIN_START_TIMEOUT_MS = 1200
const SPEECH_MAX_START_TIMEOUT_MS = 5000
const SPEECH_MAX_RETRIES = 1
const SPEECH_MAX_RECOVERIES = 3
const SPEECH_MAX_FAILURE_RETRIES = 1

const SPEECH_TIMING = Object.freeze({
    probeTtlMs: 30000,
    msPerChar: 90,
    stallMinMs: 8000,
    stallGraceMs: 3000,
    retryBaseMs: 400,
    retryMaxMs: 1200,
    // A cue only marks a transition after an item long enough for the listener to
    // have lost their place; rapid, short items would otherwise turn into chatter.
    paragraphCueMinSpeechMs: 2000
})

const DEVICE_SPEECH_ERRORS = ["audio-hardware", "audio-busy"]
const TRANSIENT_SPEECH_ERRORS = ["synthesis-failed", "network", "network-timeout"]

function notifySpeechActivity(app) {
    if (app && typeof app.notifySpeechActivity === "function") {
        app.notifySpeechActivity()
    }
}

function settleAfterCancel(ms = SPEECH_CANCEL_SETTLE_MS) {
    return new Promise(resolve => {
        let settled = false
        const finish = () => {
            if (settled) return
            settled = true
            resolve()
        }
        if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(finish)
        }
        setTimeout(finish, ms)
    })
}

function classifyProbeError(event) {
    const code = event && event.error
    return DEVICE_SPEECH_ERRORS.includes(code) ? AUDIO_PROBE.DEVICE_ERROR : AUDIO_PROBE.INCONCLUSIVE
}

function describeOutputWait(reason, target) {
    const subject = target && target.label ? `"${target.label}"` : "O dispositivo selecionado"
    switch (reason) {
        case AUDIO_WAIT_REASON.MISSING:
            return `${subject} não está disponível. Aguardando conexão.`
        case AUDIO_WAIT_REASON.NOT_DEFAULT:
            return `${subject} não é a saída padrão do sistema. Defina-o como padrão para ouvir nele.`
        default:
            return "A saída de áudio ainda não está pronta."
    }
}

const speechEngine = {
    app: null,
    monitor: null,
    unsubscribeMonitor: null,
    timing: { ...SPEECH_TIMING },
    generation: 0,
    active: false,
    paused: false,
    playbackState: PLAYBACK.IDLE,
    queue: null,
    recoveries: 0,
    failureRetries: 0,
    lastFailedContent: null,
    waitController: null,
    startTimer: null,
    stallTimer: null,
    retryTimer: null,
    startBaseline: 0,
    speechStartedAt: 0,
    utteranceSeq: 0,
    currentUtteranceId: 0,
    probeEpoch: 0,
    probePromise: null,
    probeReadyAt: 0,
    finishListeners: [],

    useApp(app) {
        this.app = app
        return this
    },

    onFinish(handler) {
        if (typeof handler !== "function") return () => { }
        this.finishListeners.push(handler)
        return () => {
            const index = this.finishListeners.indexOf(handler)
            if (index >= 0) this.finishListeners.splice(index, 1)
        }
    },

    emitFinish(result) {
        // Copy so a listener that cancels or re-enters cannot disrupt this dispatch.
        for (const handler of [...this.finishListeners]) {
            try {
                handler(result)
            } catch (error) {
                console.log(error)
            }
        }
    },

    useMonitor(monitor) {
        if (this.unsubscribeMonitor) this.unsubscribeMonitor()
        this.monitor = monitor
        this.unsubscribeMonitor = monitor.onChange(() => this.handleOutputChange())
        return this
    },

    isActive() {
        return this.active || window.speechSynthesis.speaking
    },

    isPaused() {
        return this.paused
    },

    pause() {
        if (!this.queue) return false
        if (this.paused && this.playbackState === PLAYBACK.PAUSED) return true
        this.generation++
        soundCues.stop()
        this.cancelWait()
        this.clearStartTimer()
        this.clearStallTimer()
        this.clearRetryTimer()
        this.invalidateUtterance()
        window.speechSynthesis.cancel()
        this.active = true
        this.paused = true
        this.clearNotice()
        if (this.app) this.app.statusMessage = ""
        this.setState(PLAYBACK.PAUSED)
        return true
    },

    resume() {
        if (!this.paused || !this.queue) return false
        const generation = ++this.generation
        this.paused = false
        this.recoveries = 0
        this.failureRetries = 0
        this.clearRetryTimer()
        this.active = true
        this.clearNotice()
        if (this.app) this.app.statusMessage = ""
        this.setState(PLAYBACK.PROBING)
        window.speechSynthesis.cancel()
        settleAfterCancel().then(() => {
            if (generation !== this.generation) return
            this.runQueue(generation)
        })
        return true
    },

    // Restarts the current request (or only its current chunk) without changing queue history.
    // The current contentQueue item stays "speaking" until the replay finishes normally.
    replayCurrent({ fromStart = true } = {}) {
        if (!this.queue || this.paused) return false
        const generation = ++this.generation
        soundCues.stop()
        this.cancelWait()
        this.clearStartTimer()
        this.clearStallTimer()
        this.clearRetryTimer()
        this.invalidateUtterance()
        this.recoveries = 0
        this.failureRetries = 0
        this.active = true
        this.clearNotice()
        if (fromStart) {
            this.queue.index = 0
            if (this.app) {
                this.app.playbackProgress = this.queue.chunks.length > 1
                    ? { current: 1, total: this.queue.chunks.length }
                    : null
            }
        }
        this.setState(PLAYBACK.PROBING)
        window.speechSynthesis.cancel()
        settleAfterCancel().then(() => {
            if (generation !== this.generation) return
            this.runQueue(generation)
        })
        return true
    },

    replayCurrentChunk() {
        return this.replayCurrent({ fromStart: false })
    },

    setState(state) {
        if (this.playbackState === PLAYBACK.SPEAKING && state !== PLAYBACK.SPEAKING) {
            this.accumulateSpeechTime()
        }
        this.playbackState = state
        if (state === PLAYBACK.SPEAKING && this.speechStartedAt === 0) {
            this.speechStartedAt = performance.now()
        }
        if (this.app) this.app.playbackState = state
        if (state === PLAYBACK.IDLE && this.app) this.app.playbackProgress = null
    },

    // Only audible speech counts; pauses, waits and retries must not inflate the item's
    // duration, which decides whether the next paragraph gets a cue.
    accumulateSpeechTime(now = performance.now()) {
        if (this.speechStartedAt <= 0) return
        const elapsed = Math.max(0, now - this.speechStartedAt)
        if (this.queue) this.queue.speechMs = (this.queue.speechMs || 0) + elapsed
        this.speechStartedAt = 0
    },

    setNotice(kind, message, extra = {}) {
        if (this.app) this.app.outputNotice = { kind, message, ...extra }
    },

    clearNotice(kind) {
        const app = this.app
        if (!app || !app.outputNotice) return
        if (!kind || app.outputNotice.kind === kind) app.outputNotice = null
    },

    buildUtterance(content, rate) {
        const app = this.app
        const utterance = new SpeechSynthesisUtterance(content)
        if (app && app.voice) {
            utterance.voice = app.voice
            utterance.lang = app.voice.lang
        }
        utterance.rate = rate === undefined ? (app ? app.speed : 1) : rate
        return utterance
    },

    startTimeout() {
        const base = this.startBaseline > 0 ? this.startBaseline : 0
        const raw = base > 0 ? base * 2 + 300 : SPEECH_MIN_START_TIMEOUT_MS
        return Math.min(Math.max(raw, SPEECH_MIN_START_TIMEOUT_MS), SPEECH_MAX_START_TIMEOUT_MS)
    },

    outputWaitMs() {
        const raw = this.app ? this.app.outputWaitSeconds : null
        const seconds = raw === "" || raw === null || raw === undefined ? NaN : Number(raw)
        if (!Number.isFinite(seconds) || seconds < 0) return OUTPUT_DEFAULT_WAIT_SECONDS * 1000
        return seconds * 1000
    },

    clearStartTimer() {
        if (this.startTimer !== null) {
            clearTimeout(this.startTimer)
            this.startTimer = null
        }
    },

    clearStallTimer() {
        if (this.stallTimer !== null) {
            clearTimeout(this.stallTimer)
            this.stallTimer = null
        }
    },

    clearRetryTimer() {
        if (this.retryTimer !== null) {
            clearTimeout(this.retryTimer)
            this.retryTimer = null
        }
    },

    // Events of an utterance we no longer own (cancelled, retried, superseded) must be ignored.
    invalidateUtterance() {
        this.currentUtteranceId = ++this.utteranceSeq
    },

    cancelWait() {
        if (this.waitController) {
            this.waitController.abort()
            this.waitController = null
        }
    },

    invalidateProbe() {
        this.probeEpoch++
        this.probePromise = null
        this.probeReadyAt = 0
        this.startBaseline = 0
    },

    // A silent utterance used as a readiness handshake. Only speechSynthesis'
    // "audio-hardware"/"audio-busy" errors are conclusive; anything else (no start event,
    // other errors) is inconclusive and must not block playback.
    probeOutput({ force = false } = {}) {
        const fresh = performance.now() - this.probeReadyAt < this.timing.probeTtlMs
        if (!force && this.probeReadyAt > 0 && fresh) return Promise.resolve(AUDIO_PROBE.OK)
        if (this.probePromise) return this.probePromise

        const epoch = this.probeEpoch
        const promise = new Promise(resolve => {
            let settled = false
            let timer = null
            const done = result => {
                if (settled) return
                settled = true
                clearTimeout(timer)
                if (result === AUDIO_PROBE.OK && epoch === this.probeEpoch) {
                    this.probeReadyAt = performance.now()
                }
                resolve(result)
            }

            try {
                const utterance = this.buildUtterance(".")
                utterance.volume = 0
                const startedAt = performance.now()
                let started = false

                utterance.onstart = () => {
                    started = true
                    if (epoch === this.probeEpoch) this.startBaseline = performance.now() - startedAt
                }
                utterance.onend = () => done(started ? AUDIO_PROBE.OK : AUDIO_PROBE.INCONCLUSIVE)
                utterance.onerror = event => done(classifyProbeError(event))

                window.speechSynthesis.speak(utterance)

                timer = setTimeout(() => {
                    if (started) {
                        done(AUDIO_PROBE.OK)
                    } else {
                        window.speechSynthesis.cancel()
                        done(AUDIO_PROBE.INCONCLUSIVE)
                    }
                }, this.startTimeout())
            } catch (e) {
                console.log(e)
                done(AUDIO_PROBE.INCONCLUSIVE)
            }
        })

        this.probePromise = promise
        promise.then(() => {
            if (this.probePromise === promise) this.probePromise = null
        })
        return promise
    },

    beginRequest() {
        const generation = ++this.generation
        this.cancelWait()
        this.clearStartTimer()
        this.clearStallTimer()
        this.clearRetryTimer()
        this.invalidateUtterance()
        this.accumulateSpeechTime()
        soundCues.stop()
        this.queue = null
        this.recoveries = 0
        this.failureRetries = 0
        this.lastFailedContent = null
        this.paused = false
        this.active = true
        this.clearNotice()
        this.setState(PLAYBACK.PROBING)
        return generation
    },

    async speakText(content, options = {}) {
        if (!content || content.trim().length === 0) return

        const chunks = splitSpeechChunks(content)
        if (chunks.length === 0) return

        const generation = this.beginRequest()
        this.queue = {
            chunks,
            index: 0,
            content,
            speechMs: 0,
            cuePending: options.cueBeforeStart === true
        }

        window.speechSynthesis.cancel()
        await settleAfterCancel()
        if (generation !== this.generation) return

        // Resolves once the request is accepted; waiting for the output can take a long
        // time and is observable through playbackState/outputNotice, not this promise.
        this.runQueue(generation)
    },

    runQueue(generation) {
        this.startQueue(generation).catch(e => console.log(e))
    },

    awaitOutput(generation) {
        if (!this.monitor) return Promise.resolve({ status: "ready", reason: "no-monitor" })

        const controller = new AbortController()
        const monitor = this.monitor
        this.waitController = controller
        this.setState(PLAYBACK.PROBING)

        return monitor.ensureReady({
            signal: controller.signal,
            timeoutMs: this.outputWaitMs(),
            probe: attempt => this.probeOutput({ force: attempt > 0 }),
            onWaiting: reason => {
                if (generation !== this.generation) return
                if (this.app) this.app.statusMessage = ""
                this.setState(PLAYBACK.WAITING)
                this.setNotice("waiting", describeOutputWait(reason, monitor.getTarget()), {
                    canPlayDefault: true,
                    canCancel: true
                })
            }
        }).finally(() => {
            if (this.waitController === controller) this.waitController = null
        })
    },

    // Waits for the output, then plays the queue from the current chunk. Used for the
    // first start and to resume the same chunk after an interruption.
    async startQueue(generation) {
        let outcome
        try {
            outcome = await this.awaitOutput(generation)
        } catch (e) {
            // Never trap the user behind the gate: behave like before the gate existed.
            console.log(e)
            outcome = { status: "ready", reason: "error" }
        }
        if (generation !== this.generation) return

        if (outcome.status === "ready") {
            this.clearNotice("waiting")
            await this.beginPlayback(generation)
        } else if (outcome.status === "timeout") {
            this.handleOutputTimeout(generation, outcome)
        }
    },

    // Plays the paragraph cue once per eligible transition, only after the output gate
    // is ready and always before the first utterance of this request. The pending flag
    // is consumed here so resumes, retries, recoveries and later chunks never cue again.
    async beginPlayback(generation) {
        const queue = this.queue
        if (!queue || generation !== this.generation) return

        const shouldCue = queue.cuePending === true
        queue.cuePending = false
        if (shouldCue && (!this.app || this.app.paragraphCue !== false)) {
            try {
                await soundCues.play("paragraph")
            } catch (e) {
                console.log(e)
            }
            if (generation !== this.generation || this.queue !== queue) return
        }
        this.playCurrent(generation, 0)
    },

    handleOutputTimeout(generation, outcome) {
        const app = this.app
        if (app) app.statusMessage = ""
        const policy = app && app.outputPolicy ? app.outputPolicy : OUTPUT_POLICY.NOTIFY
        const target = this.monitor ? this.monitor.getTarget() : null
        const seconds = Math.round(this.outputWaitMs() / 1000)
        const detail = `Tempo esgotado (${seconds} s). ${describeOutputWait(outcome.reason, target)}`

        if (policy === OUTPUT_POLICY.DEFAULT) {
            this.setNotice("fallback", `${detail} Reproduzindo na saída padrão do sistema.`)
            this.beginPlayback(generation).catch(e => console.log(e))
            return
        }

        if (policy === OUTPUT_POLICY.CANCEL) {
            this.abort()
            this.setNotice("cancelled", `${detail} Reprodução cancelada.`)
            return
        }

        this.active = false
        this.setState(PLAYBACK.BLOCKED)
        this.setNotice("timeout", detail, { canPlayDefault: true, canCancel: true })
        notifySpeechActivity(app)
    },

    // User chose to stop waiting and speak on whatever the system default output is.
    playOnDefault() {
        const waiting = this.playbackState === PLAYBACK.BLOCKED || this.playbackState === PLAYBACK.WAITING
        if (!waiting || !this.queue) return

        const generation = ++this.generation
        this.cancelWait()
        this.clearRetryTimer()
        this.recoveries = 0
        this.failureRetries = 0
        this.active = true
        this.setNotice("fallback", "Reproduzindo na saída padrão do sistema.")

        window.speechSynthesis.cancel()
        settleAfterCancel().then(() => {
            if (generation !== this.generation) return
            this.beginPlayback(generation).catch(e => console.log(e))
        })
    },

    playCurrent(generation, attempt) {
        const app = this.app
        const queue = this.queue
        if (!queue || generation !== this.generation) return

        const chunk = queue.chunks[queue.index]
        if (chunk === undefined) {
            this.finishPlayback(generation)
            return
        }
        if (app) {
            app.playbackProgress = queue.chunks.length > 1
                ? { current: queue.index + 1, total: queue.chunks.length }
                : null
        }

        const utteranceId = ++this.utteranceSeq
        this.currentUtteranceId = utteranceId
        const isCurrent = () => generation === this.generation && utteranceId === this.currentUtteranceId

        const rate = app ? app.speed : 1
        const utterance = this.buildUtterance(chunk, rate)
        const startedAt = performance.now()
        let started = false

        utterance.onstart = () => {
            if (!isCurrent()) return
            started = true
            this.clearStartTimer()
            this.startBaseline = performance.now() - startedAt
            this.active = true
            this.setState(PLAYBACK.SPEAKING)
            if (app) app.statusMessage = "On"
            this.armStallTimer(generation, utteranceId, chunk, rate)
            notifySpeechActivity(app)
        }

        utterance.onboundary = () => {
            if (isCurrent() && started) this.armStallTimer(generation, utteranceId, chunk, rate)
        }

        utterance.onend = () => {
            if (!isCurrent()) return
            this.clearStartTimer()
            this.clearStallTimer()
            this.recoveries = 0
            this.failureRetries = 0
            queue.index++
            if (queue.index >= queue.chunks.length) {
                this.finishPlayback(generation)
            } else {
                this.playCurrent(generation, 0)
            }
        }

        utterance.onerror = event => {
            if (!isCurrent()) return
            this.clearStartTimer()
            this.clearStallTimer()
            const code = (event && event.error) || "speech-error"
            if (DEVICE_SPEECH_ERRORS.includes(code)) {
                this.recoverCurrentChunk(generation)
            } else if (TRANSIENT_SPEECH_ERRORS.includes(code)) {
                this.retryCurrentChunk(generation, code)
            } else {
                this.finishPlayback(generation, {
                    status: "failed",
                    reason: code
                })
            }
        }

        window.speechSynthesis.speak(utterance)

        this.clearStartTimer()
        this.startTimer = setTimeout(() => {
            this.startTimer = null
            if (!isCurrent() || started) return

            if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
                this.active = true
                this.setState(PLAYBACK.SPEAKING)
                if (app) app.statusMessage = "On"
                return
            }

            if (attempt >= SPEECH_MAX_RETRIES) {
                this.finishPlayback(generation, { status: "failed", reason: "start-timeout" })
                return
            }

            this.invalidateUtterance()
            window.speechSynthesis.cancel()
            settleAfterCancel().then(() => {
                if (generation !== this.generation) return
                this.playCurrent(generation, attempt + 1)
            })
        }, this.startTimeout())
    },

    // The browser exposes no playback position, so a stalled utterance is detected by
    // silence: no boundary/end event for longer than the chunk should take.
    armStallTimer(generation, utteranceId, chunk, utteranceRate) {
        this.clearStallTimer()
        const rawRate = utteranceRate === undefined
            ? (this.app && this.app.speed)
            : utteranceRate
        const rate = Math.max(Number(rawRate) || 1, 0.1)
        const expected = (chunk.length * this.timing.msPerChar) / rate
        const delay = Math.max(this.timing.stallMinMs, expected * 1.5 + this.timing.stallGraceMs)

        this.stallTimer = setTimeout(() => {
            this.stallTimer = null
            if (generation !== this.generation || utteranceId !== this.currentUtteranceId) return
            this.recoverCurrentChunk(generation)
        }, delay)
    },

    // Transient synthesis failure: retry the current chunk a bounded number of times
    // with a short backoff. Permanent errors and user cancellations never reach here.
    retryCurrentChunk(generation, reason) {
        if (generation !== this.generation || !this.queue) return
        this.clearStartTimer()
        this.clearStallTimer()
        this.clearRetryTimer()
        this.invalidateUtterance()

        if (this.failureRetries >= SPEECH_MAX_FAILURE_RETRIES) {
            window.speechSynthesis.cancel()
            this.finishPlayback(generation, { status: "failed", reason })
            return
        }

        this.failureRetries++
        this.active = true
        if (this.app) this.app.statusMessage = ""
        this.setState(PLAYBACK.RETRYING)

        const delay = Math.min(
            this.timing.retryBaseMs * Math.pow(2, this.failureRetries - 1),
            this.timing.retryMaxMs
        )
        this.retryTimer = setTimeout(() => {
            this.retryTimer = null
            if (generation !== this.generation) return
            window.speechSynthesis.cancel()
            settleAfterCancel().then(() => {
                if (generation !== this.generation) return
                this.runQueue(generation)
            })
        }, delay)
    },

    discardFailedSpeech() {
        this.lastFailedContent = null
        this.clearNotice("error")
    },

    // Manual retry for failed speech that is not represented by a queue item.
    retryLastFailed() {
        const content = this.lastFailedContent
        if (!content) return false
        this.lastFailedContent = null
        this.speakText(content).catch(e => console.log(e))
        return true
    },

    // Interrupted mid-chunk (device error, output lost, stall): re-run the same chunk
    // once the output is ready again. Text already completed is never repeated.
    recoverCurrentChunk(generation) {
        if (generation !== this.generation || !this.queue) return

        this.clearStartTimer()
        this.clearStallTimer()
        this.clearRetryTimer()
        this.invalidateUtterance()

        if (this.recoveries >= SPEECH_MAX_RECOVERIES) {
            window.speechSynthesis.cancel()
            this.finishPlayback(generation, { status: "failed", reason: "recovery-exhausted" })
            return
        }

        this.recoveries++
        this.active = true
        window.speechSynthesis.cancel()
        if (this.app) this.app.statusMessage = ""
        this.setState(PLAYBACK.PROBING)

        settleAfterCancel().then(() => {
            if (generation !== this.generation) return
            this.runQueue(generation)
        })
    },

    showFailureNotice(reason) {
        if (reason === "recovery-exhausted") {
            this.setNotice("error", "Não foi possível retomar a leitura. Verifique a saída de áudio e tente novamente.", { canRetry: true })
            return
        }
        this.setNotice("error", "Não foi possível reproduzir o áudio. Tente novamente.", { canRetry: true })
    },

    finishPlayback(generation, result = { status: "completed" }) {
        if (generation !== this.generation) return
        this.clearStartTimer()
        this.clearStallTimer()
        this.clearRetryTimer()
        this.invalidateUtterance()
        this.accumulateSpeechTime()
        const finishedQueue = this.queue
        const speechMs = finishedQueue ? finishedQueue.speechMs || 0 : 0
        const status = result && result.status ? result.status : "completed"
        const failed = status === "failed"
        if (failed && finishedQueue) this.lastFailedContent = finishedQueue.content
        this.queue = null
        this.speechStartedAt = 0
        this.active = false
        this.paused = false
        this.setState(PLAYBACK.IDLE)
        if (this.app) this.app.statusMessage = ""
        if (failed) this.showFailureNotice(result.reason)
        notifySpeechActivity(this.app)
        this.emitFinish({
            ...(result || {}),
            status,
            speechMs,
            cueNextItem: status === "completed" && speechMs >= this.timing.paragraphCueMinSpeechMs
        })
        if (status === "completed" && generation === this.generation) {
            this.scheduleReadingEndCue(generation)
        }
    },

    // Finish listeners start the next item synchronously, advancing the generation;
    // in that case no cue is scheduled at all. When the reading really ended, one
    // microtask lets any asynchronous hand-off run first, then the cue plays once the
    // engine is idle. A new request stops it.
    scheduleReadingEndCue(generation) {
        if (this.app && this.app.readingEndCue === false) return
        Promise.resolve().then(() => {
            if (generation !== this.generation) return
            soundCues.playReadingEnd().catch(() => { })
        })
    },

    abort() {
        this.generation++
        soundCues.stop()
        this.cancelWait()
        this.clearStartTimer()
        this.clearStallTimer()
        this.clearRetryTimer()
        this.invalidateUtterance()
        this.accumulateSpeechTime()
        this.queue = null
        this.speechStartedAt = 0
        this.failureRetries = 0
        this.lastFailedContent = null
        this.active = false
        this.paused = false
        this.setState(PLAYBACK.IDLE)
        this.clearNotice()
        window.speechSynthesis.cancel()
        if (this.app) this.app.statusMessage = ""
        notifySpeechActivity(this.app)
        this.emitFinish({ status: "cancelled", reason: "aborted", speechMs: 0, cueNextItem: false })
    },

    handleOutputChange() {
        this.invalidateProbe()

        if (this.playbackState !== PLAYBACK.SPEAKING || !this.queue || !this.monitor) return

        const generation = this.generation
        this.monitor.checkTarget().then(check => {
            if (generation !== this.generation || this.playbackState !== PLAYBACK.SPEAKING) return
            if (!check.available) this.recoverCurrentChunk(generation)
        })
    }
}

const outputMonitor = createAudioOutputMonitor()

const services = {
    sortTagsByFavorite,
    sortVoicesByFavorite,
    buildVoiceList,
    app: null,
    unsubscribeOutput: null,
    _lastFocusClipboardFingerprint: null,
    _focusClipboardPending: false,
    _focusClipboardGeneration: 0,
    _clipboardSpeechContent: null,
    useApp(app) {
        this.app = app
        this._lastFocusClipboardFingerprint = null
        this._focusClipboardPending = false
        this._focusClipboardGeneration++
        this._clipboardSpeechContent = null
        speechEngine.useApp(app)
        speechEngine.useMonitor(outputMonitor)
        contentQueue.useApp(app, speechEngine)

        if (this.unsubscribeOutput) this.unsubscribeOutput()
        this.unsubscribeOutput = outputMonitor.onChange(() => this.syncOutputInfo())

        outputMonitor.setTarget(app.outputTarget)
        outputMonitor.start()
        this.syncOutputInfo()
        return this
    },
    dispose() {
        if (this.unsubscribeOutput) this.unsubscribeOutput()
        this.unsubscribeOutput = null
        outputMonitor.stop()
        contentQueue.dispose()
        speechEngine.abort()
        soundCues.dispose()
        this._clipboardSpeechContent = null
    },
    syncOutputInfo() {
        if (this.app) this.app.outputInfo = outputMonitor.snapshot()
    },
    setOutputTarget(target) {
        outputMonitor.setTarget(target)
        this.syncOutputInfo()
    },
    async requestOutputAccess() {
        const result = await outputMonitor.requestPermission()
        this.syncOutputInfo()
        return result
    },
    playOnDefaultOutput() {
        speechEngine.playOnDefault()
    },
    dismissOutputNotice() {
        speechEngine.clearNotice()
    },
    unlockSoundCues() {
        return soundCues.unlock()
    },
    async previewParagraphCue() {
        const ready = await soundCues.unlock()
        if (!ready) return false
        return soundCues.play("paragraph")
    },
    async previewReadingEndCue() {
        const ready = await soundCues.unlock()
        if (!ready) return false
        return soundCues.playReadingEnd()
    },
    stopParagraphCue() {
        soundCues.stop("paragraph")
    },
    stopReadingEndCue() {
        soundCues.stop("reading-end")
    },
    stopSoundCues() {
        soundCues.stop()
    },
    async updateLanguageListBySelectedTag(tag) {
        const self = this.app

        if (self.selectedVoiceTags.includes(tag)) {
            self.selectedVoiceTags.splice(self.selectedVoiceTags.indexOf(tag), 1)
        } else {
            self.selectedVoiceTags.push(tag)
        }

        localStorage.setItem('speech_sel_tags', JSON.stringify(self.selectedVoiceTags))

        const allVoices = window.speechSynthesis.getVoices()

        const values = buildVoiceList(allVoices, self.selectedVoiceTags, self.favoriteVoices)

        self.voices = [...values]
        if (!self.voice || !values.some(v => v.name === self.voice.name)) {
            self.voice = values[0] || null
        }
    },
    async configVoicesAsync() {
        const self = this.app

        function autoPreselectFavorites(allVoices) {
            if (!self.favoriteVoices || self.favoriteVoices.length === 0) return
            const favVoices = allVoices.filter(v => self.favoriteVoices.includes(v.name))
            const favLangs = [...new Set(favVoices.map(v => v.lang))]
            let changed = false
            for (const lang of favLangs) {
                if (!self.selectedVoiceTags.includes(lang)) {
                    self.selectedVoiceTags.push(lang)
                    changed = true
                }
            }
            if (changed) {
                localStorage.setItem('speech_sel_tags', JSON.stringify(self.selectedVoiceTags))
            }
        }

        function onVoicesReady() {
            const allVoices = window.speechSynthesis.getVoices()

            const langs = allVoices
                .map(t => t.lang)
                .filter((t, i, arr) => arr.indexOf(t) === i)
                .sort()

            self.voiceTags = sortTagsByFavorite(langs, self.favoriteTags)

            autoPreselectFavorites(allVoices)

            const savedVoice = restoreSavedVoice(self, allVoices)

            if (self.selectedVoiceTags && self.selectedVoiceTags.length > 0) {
                const filtered = buildVoiceList(allVoices, self.selectedVoiceTags, self.favoriteVoices)

                if (filtered.length > 0) {
                    self.voices = [...filtered]
                    self.voice = pickPreferredVoice(self, filtered, savedVoice)
                    self.voiceSelectionReady = true
                    return
                }
            }

            function isValidVoice(voice, targets) {
                return targets.some(t => String(voice.name).toUpperCase().includes(t))
            }

            const target = ["STEFFAN", "THALITA"]
            const defaults = allVoices.filter(t => isValidVoice(t, target))
            if (defaults.length > 0) {
                self.voices = [...defaults]
                self.voice = savedVoice && defaults.some(v => v.name === savedVoice.name)
                    ? defaults.find(v => v.name === savedVoice.name)
                    : defaults[0]
                self.voiceSelectionReady = true
            }
        }

        window.speechSynthesis.addEventListener("voiceschanged", onVoicesReady, { once: true })

        if (typeof navigator.clipboard.readText !== "function") {
            self.buttonSpeechTextContent = "Speech"
        }

        try {
            const allVoices = window.speechSynthesis.getVoices()

            const langs = allVoices
                .map(t => t.lang)
                .filter((t, i, arr) => arr.indexOf(t) === i)
                .sort()
            self.voiceTags = sortTagsByFavorite(langs, self.favoriteTags)

            autoPreselectFavorites(allVoices)

            const savedVoice = restoreSavedVoice(self, allVoices)

            if (self.selectedVoiceTags && self.selectedVoiceTags.length > 0) {
                const filtered = buildVoiceList(allVoices, self.selectedVoiceTags, self.favoriteVoices)

                if (filtered.length > 0) {
                    self.voices = [...filtered]
                    self.voice = pickPreferredVoice(self, filtered, savedVoice)
                    self.voiceSelectionReady = true
                    return
                }
            }

            function isValidVoice(voice, targets) {
                return targets.some(t => String(voice.name).toUpperCase().includes(t))
            }

            const target = ["STEFFAN", "THALITA"]
            self.voices = allVoices.filter(t => isValidVoice(t, target))
            self.voice = savedVoice && self.voices.some(v => v.name === savedVoice.name)
                ? self.voices.find(v => v.name === savedVoice.name)
                : self.voices[0]

            if (self.voice == null) {
                throw "Fail"
            }

            self.voiceSelectionReady = true
        } catch {
            window.speechSynthesis.addEventListener("voiceschanged", () => onVoicesReady(), { once: true })
        }
    },
    enqueueContent(rawText) {
        return contentQueue.enqueue(rawText)
    },
    removeQueuedContent(id) {
        return contentQueue.removeItem(id)
    },
    retryQueuedContent(id) {
        return contentQueue.retryItem(id)
    },
    clearQueuedContent() {
        contentQueue.clearQueued()
    },
    pauseQueuedContent() {
        return contentQueue.pauseQueue()
    },
    resumeQueuedContent() {
        return contentQueue.resumeQueue()
    },
    rewindQueuedContent(id) {
        return contentQueue.rewindItem(id)
    },
    replayCurrentSpeech() {
        return speechEngine.replayCurrent()
    },
    replayCurrentChunk() {
        return speechEngine.replayCurrentChunk()
    },
    retryLastFailedSpeech() {
        const failedId = contentQueue.lastFailedId
        if (failedId !== null && failedId !== undefined) {
            const failed = contentQueue.items.find(item => item.id === failedId && item.status === "error")
            if (failed) return contentQueue.retryItem(failedId)
        }
        return speechEngine.retryLastFailed()
    },
    clearAllQueuedContent() {
        contentQueue.reset()
    },
    invalidateFocusClipboard() {
        this._focusClipboardGeneration++
        this._focusClipboardPending = false
    },
    markSpeechContentEdited() {
        this._clipboardSpeechContent = null
    },
    isClipboardSpeechContentUnchanged() {
        const app = this.app
        return this._clipboardSpeechContent !== null &&
            Boolean(app) &&
            app.speechContent === this._clipboardSpeechContent
    },
    clearClipboardSpeechContentIfUnchanged() {
        const app = this.app
        const clipboardContent = this._clipboardSpeechContent
        if (!app || clipboardContent === null) return false
        this._clipboardSpeechContent = null
        if (app.speechContent !== clipboardContent) return false
        app.speechContent = ""
        return true
    },
    async speechAsync(options = {}) {
        const self = this.app

        try {
            if (typeof navigator.clipboard.readText === "function") {
                const temp = await navigator.clipboard.readText()
                self.speechContent = temp
                this._clipboardSpeechContent = temp
            }
        } catch (e) {
            console.log(e)
        }

        const parts = speechPartsFor(self, self.speechContent)
        if (wantsQueue(self, options)) return enqueueSpeechParts(parts)
        if (self.splitSegments) {
            if (parts.length === 0) return { ok: false, reason: "empty" }
            if (parts.length > 1) {
                contentQueue.reset()
                speechEngine.abort()
                return enqueueSpeechParts(parts)
            }
            contentQueue.reset()
            await speechEngine.speakText(normalizeSpeechContent(parts[0]))
            return
        }
        contentQueue.reset()
        await speechEngine.speakText(normalizeSpeechContent(self.speechContent))
    },
    speakCurrentContent(options = {}) {
        const self = this.app
        const parts = speechPartsFor(self, self.speechContent)
        if (wantsQueue(self, options)) return enqueueSpeechParts(parts)
        if (self.splitSegments) {
            if (parts.length === 0) return { ok: false, reason: "empty" }
            if (parts.length > 1) {
                contentQueue.reset()
                speechEngine.abort()
                return enqueueSpeechParts(parts)
            }
            contentQueue.reset()
            speechEngine.speakText(normalizeSpeechContent(parts[0]))
            return
        }
        contentQueue.reset()
        speechEngine.speakText(normalizeSpeechContent(self.speechContent))
    },
    async speakFromClipboard() {
        const self = this.app
        if (!self) return { ok: false, reason: "no-app" }
        if (this._focusClipboardPending) return { ok: false, reason: "busy" }
        if (typeof navigator.clipboard.readText !== "function") {
            return { ok: false, reason: "unavailable" }
        }

        const generation = this._focusClipboardGeneration
        this._focusClipboardPending = true
        try {
            let temp
            try {
                temp = await navigator.clipboard.readText()
            } catch (e) {
                console.log(e)
                return { ok: false, reason: "clipboard-error" }
            }

            if (generation !== this._focusClipboardGeneration) {
                return { ok: false, reason: "stale" }
            }

            const fingerprint = createContentFingerprint(temp)
            // Auto-speak ignores the same clipboard until it changes, even after the
            // item has already finished playing. Check before touching speechContent so
            // an ignored clipboard cannot overwrite text supplied by the user.
            if (fingerprint === this._lastFocusClipboardFingerprint) {
                const duplicate = contentQueue.items.find(item => item.fingerprint === fingerprint)
                return {
                    ok: false,
                    reason: "duplicate",
                    status: duplicate && duplicate.status !== "done" ? duplicate.status : "done",
                    ...(duplicate && duplicate.status !== "done" ? { item: { ...duplicate } } : {})
                }
            }
            this._lastFocusClipboardFingerprint = fingerprint

            const parts = speechPartsFor(self, temp)
            const result = enqueueSpeechParts(parts)
            if (result && result.ok) {
                self.speechContent = temp
                this._clipboardSpeechContent = temp
            }
            return result
        } finally {
            if (generation === this._focusClipboardGeneration) {
                this._focusClipboardPending = false
            }
        }
    },
    isSpeechActive() {
        return speechEngine.isActive()
    },
    abort() {
        contentQueue.reset()
        speechEngine.abort()
    }
}

export {
    speechEngine,
    services,
    outputMonitor,
    OUTPUT_DEFAULT_WAIT_SECONDS,
    PLAYBACK,
    OUTPUT_POLICY
}
