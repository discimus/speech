const PARAGRAPH_CUE_STORAGE_KEY = "speech_paragraph_cue"
const READING_END_CUE_STORAGE_KEY = "speech_reading_end_cue"

// A single soft, mid-frequency blip: long enough to be perceived as a tone, short
// enough not to compete with speech. The trailing silence keeps the cue separated
// from the first spoken syllable.
const PARAGRAPH_CUE_CONFIG = Object.freeze({
    notes: Object.freeze([
        Object.freeze({ frequencyHz: 720, durationMs: 80 })
    ]),
    noteGapMs: 0,
    gapMs: 50,
    attackMs: 8,
    harmonicGain: 0.18,
    peakGain: 0.12
})

// Two soft descending notes in the same timbre family as the paragraph blip. The
// wider gesture and lower ending make "finished" distinct from "next paragraph"
// without becoming an alert.
const READING_END_CUE_CONFIG = Object.freeze({
    notes: Object.freeze([
        Object.freeze({ frequencyHz: 660, durationMs: 72 }),
        Object.freeze({ frequencyHz: 495, durationMs: 86 })
    ]),
    noteGapMs: 18,
    gapMs: 0,
    attackMs: 8,
    harmonicGain: 0.18,
    peakGain: 0.12
})

const CUE_CONFIGS = Object.freeze({
    paragraph: PARAGRAPH_CUE_CONFIG,
    "reading-end": READING_END_CUE_CONFIG
})

const CUE_TIMEOUT_MARGIN_MS = 250

function cueTotalMs(config) {
    const notesMs = config.notes.reduce((sum, note) => sum + note.durationMs, 0)
    return notesMs + config.noteGapMs * Math.max(0, config.notes.length - 1) + config.gapMs
}

function renderCueSamples(sampleRate, config) {
    const rate = Math.max(Number(sampleRate) || 44100, 1)
    const length = Math.max(1, Math.ceil(rate * cueTotalMs(config) / 1000))
    const samples = new Float32Array(length)
    const noteGapSamples = Math.round(rate * config.noteGapMs / 1000)
    const harmonicGain = config.harmonicGain
    const fundamentalGain = 1 - harmonicGain
    let offset = 0

    for (const note of config.notes) {
        const noteSamples = Math.round(rate * note.durationMs / 1000)
        const attackSamples = Math.min(noteSamples, Math.max(1, Math.round(rate * config.attackMs / 1000)))
        const decaySamples = Math.max(1, noteSamples - attackSamples)
        const fundamentalStep = 2 * Math.PI * note.frequencyHz / rate
        const harmonicStep = fundamentalStep * 2

        for (let i = 0; i < noteSamples && offset + i < length; i++) {
            let envelope = 1
            if (i < attackSamples) {
                envelope = Math.sin((i / attackSamples) * Math.PI / 2) ** 2
            }
            const decayProgress = Math.min(1, Math.max(0, (i - attackSamples) / decaySamples))
            envelope *= (1 - decayProgress) ** 2

            const wave = fundamentalGain * Math.sin(fundamentalStep * i) +
                harmonicGain * Math.sin(harmonicStep * i)
            samples[offset + i] += config.peakGain * envelope * wave
        }
        offset += noteSamples + noteGapSamples
    }

    return samples
}

function renderParagraphCueSamples(sampleRate) {
    return renderCueSamples(sampleRate, PARAGRAPH_CUE_CONFIG)
}

function renderReadingEndCueSamples(sampleRate) {
    return renderCueSamples(sampleRate, READING_END_CUE_CONFIG)
}

/**
 * Synthesizes and plays the app's sound cues with one shared Web Audio context.
 * Nothing is loaded from the network, and the AudioContext is created lazily so a
 * blocked autoplay policy can never delay or interrupt speech.
 */
function createSoundCues(options = {}) {
    // Browser timers must never be invoked as methods of another object (that binds the
    // wrong receiver and throws "Illegal invocation"). Keep them as standalone functions.
    const scheduleTimeout = options.setTimeout || ((fn, ms) => setTimeout(fn, ms))
    const cancelTimeout = options.clearTimeout || (id => clearTimeout(id))
    const getWindow = options.getWindow ||
        (() => (typeof window !== "undefined" ? window : null))

    let context = null
    const buffers = new Map()
    let current = null
    let unlockPromise = null

    function ensureContext() {
        if (context) return context
        const win = getWindow()
        const AudioContextCtor = win && (win.AudioContext || win.webkitAudioContext)
        if (!AudioContextCtor) return null
        try {
            context = new AudioContextCtor()
        } catch {
            context = null
        }
        return context
    }

    function normalizeKind(kind) {
        return kind === "reading-end" ? "reading-end" : "paragraph"
    }

    function getBuffer(audioContext, kind) {
        if (buffers.has(kind)) return buffers.get(kind)
        const config = CUE_CONFIGS[kind]
        const sampleRate = Math.max(Number(audioContext.sampleRate) || 44100, 1)
        const samples = renderCueSamples(sampleRate, config)
        const cueBuffer = audioContext.createBuffer(1, samples.length, sampleRate)
        if (typeof cueBuffer.copyToChannel === "function") {
            cueBuffer.copyToChannel(samples, 0)
        } else {
            cueBuffer.getChannelData(0).set(samples)
        }
        buffers.set(kind, cueBuffer)
        return cueBuffer
    }

    function unlock() {
        const audioContext = ensureContext()
        if (!audioContext) return Promise.resolve(false)
        if (audioContext.state === "running") return Promise.resolve(true)
        if (unlockPromise) return unlockPromise

        let resumeResult
        try {
            resumeResult = audioContext.resume()
        } catch {
            return Promise.resolve(false)
        }
        unlockPromise = Promise.resolve(resumeResult)
            .then(() => audioContext.state === "running")
            .catch(() => false)
            .then(ready => {
                unlockPromise = null
                return ready
            })
        return unlockPromise
    }

    // Resolves true when the cue finished playing, or false when it could not play
    // (unsupported, blocked by autoplay, stopped, or interrupted). Never rejects.
    function play(kind = "paragraph") {
        const normalized = normalizeKind(kind)
        stop()
        const audioContext = ensureContext()
        if (!audioContext || audioContext.state !== "running") return Promise.resolve(false)

        let source = null
        try {
            const config = CUE_CONFIGS[normalized]
            const cueBuffer = getBuffer(audioContext, normalized)
            source = audioContext.createBufferSource()
            source.buffer = cueBuffer
            source.connect(audioContext.destination)
            const durationMs = Math.ceil(
                (Number(cueBuffer.duration) || cueTotalMs(config) / 1000) * 1000
            )

            return new Promise(resolve => {
                let settled = false
                const entry = { source, kind: normalized, timer: null, finish: null }
                const finish = played => {
                    if (settled) return
                    settled = true
                    if (entry.timer !== null) {
                        try { cancelTimeout(entry.timer) } catch { }
                        entry.timer = null
                    }
                    if (current === entry) current = null
                    resolve(played)
                }

                try {
                    entry.finish = finish
                    current = entry
                    source.onended = () => finish(true)
                    entry.timer = scheduleTimeout(() => {
                        entry.timer = null
                        try { source.stop() } catch { }
                        finish(false)
                    }, durationMs + CUE_TIMEOUT_MARGIN_MS)
                    source.start(0)
                } catch {
                    try { source.stop() } catch { }
                    try { source.disconnect() } catch { }
                    finish(false)
                }
            }).catch(() => false)
        } catch {
            if (source) {
                try { source.disconnect() } catch { }
            }
            if (current && current.source === source) current = null
            return Promise.resolve(false)
        }
    }

    function playReadingEnd() {
        return play("reading-end")
    }

    function stop(kind) {
        const entry = current
        if (!entry) return
        if (kind && entry.kind !== normalizeKind(kind)) return
        current = null
        try { entry.source.stop() } catch { }
        try { entry.source.disconnect() } catch { }
        entry.finish(false)
    }

    function dispose() {
        stop()
        const audioContext = context
        context = null
        buffers.clear()
        unlockPromise = null
        if (audioContext && typeof audioContext.close === "function") {
            try {
                const closing = audioContext.close()
                if (closing && typeof closing.catch === "function") closing.catch(() => { })
            } catch { }
        }
    }

    return { unlock, play, playReadingEnd, stop, dispose }
}

const soundCues = createSoundCues()

export {
    PARAGRAPH_CUE_CONFIG,
    READING_END_CUE_CONFIG,
    PARAGRAPH_CUE_STORAGE_KEY,
    READING_END_CUE_STORAGE_KEY,
    createSoundCues,
    soundCues,
    renderParagraphCueSamples,
    renderReadingEndCueSamples
}
