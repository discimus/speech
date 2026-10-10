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

const services = {
    sortTagsByFavorite,
    sortVoicesByFavorite,
    buildVoiceList,
    app: null,
    useApp(app) {
        this.app = app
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

        const content = self.speechContent
            .replaceAll("\-\n", "")
            .replaceAll(/\-\s+\n/g, "")
            .replaceAll("\-\t", "")
            .replaceAll("\r", " ")
            .replaceAll("\n", " ")

        if (!content || content.trim().length === 0) return

        window.speechSynthesis.cancel()

        const utterance = new SpeechSynthesisUtterance(content)

        if (self.voice) {
            utterance.voice = self.voice
            utterance.lang = self.voice.lang
        }
        utterance.rate = self.speed

        self.statusMessage = "On"

        utterance.onend = () => self.statusMessage = ""
        utterance.onerror = () => self.statusMessage = ""

        window.speechSynthesis.speak(utterance)
    },
    abort() {
        window.speechSynthesis.cancel()
        if (this.app) {
            this.app.statusMessage = ""
        }
    },
    speakCurrentContent() {
        const self = this.app

        const content = self.speechContent
            .replaceAll("\-\n", "")
            .replaceAll(/\-\s+\n/g, "")
            .replaceAll("\-\t", "")
            .replaceAll("\r", " ")
            .replaceAll("\n", " ")

        if (!content || content.trim().length === 0) return

        window.speechSynthesis.cancel()

        const utterance = new SpeechSynthesisUtterance(content)

        if (self.voice) {
            utterance.voice = self.voice
            utterance.lang = self.voice.lang
        }
        utterance.rate = self.speed

        self.statusMessage = "On"

        utterance.onend = () => self.statusMessage = ""
        utterance.onerror = () => self.statusMessage = ""

        window.speechSynthesis.speak(utterance)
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

        const content = self.speechContent
            .replaceAll("\-\n", "")
            .replaceAll(/\-\s+\n/g, "")
            .replaceAll("\-\t", "")
            .replaceAll("\r", " ")
            .replaceAll("\n", " ")

        if (!content || content.trim().length === 0) return

        window.speechSynthesis.cancel()

        const utterance = new SpeechSynthesisUtterance(content)

        if (self.voice) {
            utterance.voice = self.voice
            utterance.lang = self.voice.lang
        }
        utterance.rate = self.speed

        self.statusMessage = "On"

        utterance.onend = () => self.statusMessage = ""
        utterance.onerror = () => self.statusMessage = ""

        window.speechSynthesis.speak(utterance)
    }
}
