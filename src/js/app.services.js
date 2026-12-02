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

function normalizeSpeechContent(text) {
    return (text || "")
        .replaceAll("\-\n", "")
        .replaceAll(/\-\s+\n/g, "")
        .replaceAll("\-\t", "")
        .replaceAll("\r", " ")
        .replaceAll("\n", " ")
}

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

const speechEngine = {
    app: null,
    generation: 0,
    active: false,
    warmedUp: false,
    warmingUp: false,
    warmUpPromise: null,
    startTimer: null,
    startBaseline: 0,
    devicesWatched: false,

    useApp(app) {
        this.app = app
        return this
    },

    isActive() {
        return this.active || window.speechSynthesis.speaking
    },

    buildUtterance(content) {
        const app = this.app
        const utterance = new SpeechSynthesisUtterance(content)
        if (app && app.voice) {
            utterance.voice = app.voice
            utterance.lang = app.voice.lang
        }
        utterance.rate = app ? app.speed : 1
        return utterance
    },

    startTimeout() {
        const base = this.startBaseline > 0 ? this.startBaseline : 0
        const raw = base > 0 ? base * 2 + 300 : SPEECH_MIN_START_TIMEOUT_MS
        return Math.min(Math.max(raw, SPEECH_MIN_START_TIMEOUT_MS), SPEECH_MAX_START_TIMEOUT_MS)
    },

    clearStartTimer() {
        if (this.startTimer !== null) {
            clearTimeout(this.startTimer)
            this.startTimer = null
        }
    },

    warmUp() {
        if (this.warmedUp) return Promise.resolve(true)
        if (this.warmUpPromise) return this.warmUpPromise

        this.warmingUp = true
        this.warmUpPromise = new Promise(resolve => {
            let settled = false
            const done = ok => {
                if (settled) return
                settled = true
                this.warmingUp = false
                this.warmUpPromise = null
                if (ok) this.warmedUp = true
                resolve(ok)
            }

            try {
                const utterance = this.buildUtterance(".")
                utterance.volume = 0
                const startedAt = performance.now()
                let started = false

                utterance.onstart = () => {
                    started = true
                    this.startBaseline = performance.now() - startedAt
                }
                utterance.onend = () => done(started)
                utterance.onerror = () => done(false)

                window.speechSynthesis.speak(utterance)

                setTimeout(() => {
                    if (!started) {
                        window.speechSynthesis.cancel()
                        done(false)
                    } else {
                        done(true)
                    }
                }, this.startTimeout())
            } catch (e) {
                console.log(e)
                done(false)
            }
        })

        return this.warmUpPromise
    },

    async speakText(content) {
        if (!content || content.trim().length === 0) return

        const generation = ++this.generation
        this.active = true

        window.speechSynthesis.cancel()
        this.clearStartTimer()

        await settleAfterCancel()
        if (generation !== this.generation) return

        await this.warmUp()
        if (generation !== this.generation) return

        this.runUtterance(content, generation, 0)
    },

    runUtterance(content, generation, attempt) {
        const app = this.app
        const utterance = this.buildUtterance(content)
        const startedAt = performance.now()
        let started = false

        utterance.onstart = () => {
            if (generation !== this.generation) return
            started = true
            this.clearStartTimer()
            this.startBaseline = performance.now() - startedAt
            this.active = true
            if (app) app.statusMessage = "On"
            notifySpeechActivity(app)
        }

        const finish = () => {
            if (generation !== this.generation) return
            this.clearStartTimer()
            this.active = false
            if (app) app.statusMessage = ""
            notifySpeechActivity(app)
        }

        utterance.onend = finish
        utterance.onerror = finish

        window.speechSynthesis.speak(utterance)

        this.startTimer = setTimeout(() => {
            this.startTimer = null
            if (generation !== this.generation) return
            if (started) return

            if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
                this.active = true
                if (app) app.statusMessage = "On"
                return
            }

            if (attempt >= SPEECH_MAX_RETRIES) {
                finish()
                return
            }

            window.speechSynthesis.cancel()
            settleAfterCancel().then(() => {
                if (generation !== this.generation) return
                this.runUtterance(content, generation, attempt + 1)
            })
        }, this.startTimeout())
    },

    abort() {
        this.generation++
        this.clearStartTimer()
        this.active = false
        window.speechSynthesis.cancel()
        if (this.app) this.app.statusMessage = ""
        notifySpeechActivity(this.app)
    },

    handleDeviceChange() {
        this.warmedUp = false
        this.warmingUp = false
        this.warmUpPromise = null
        this.startBaseline = 0
    },

    watchDevices() {
        if (this.devicesWatched) return
        if (navigator.mediaDevices && typeof navigator.mediaDevices.addEventListener === "function") {
            navigator.mediaDevices.addEventListener("devicechange", () => this.handleDeviceChange())
            this.devicesWatched = true
        }
    }
}

const services = {
    sortTagsByFavorite,
    sortVoicesByFavorite,
    buildVoiceList,
    app: null,
    useApp(app) {
        this.app = app
        speechEngine.useApp(app)
        speechEngine.watchDevices()
        return this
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
    async speechAsync() {
        const self = this.app

        try {
            if (typeof navigator.clipboard.readText === "function") {
                const temp = await navigator.clipboard.readText()
                self.speechContent = temp
            }
        } catch (e) {
            console.log(e)
        }

        await speechEngine.speakText(normalizeSpeechContent(self.speechContent))
    },
    speakCurrentContent() {
        const self = this.app
        return speechEngine.speakText(normalizeSpeechContent(self.speechContent))
    },
    async speakFromClipboard() {
        const self = this.app

        try {
            if (typeof navigator.clipboard.readText === "function") {
                const temp = await navigator.clipboard.readText()
                self.speechContent = temp
            }
        } catch (e) {
            console.log(e)
            return
        }

        await speechEngine.speakText(normalizeSpeechContent(self.speechContent))
    },
    isSpeechActive() {
        return speechEngine.isActive()
    },
    abort() {
        speechEngine.abort()
    }
}
