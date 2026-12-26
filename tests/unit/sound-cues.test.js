import test from "node:test"
import assert from "node:assert/strict"
import {
    PARAGRAPH_CUE_CONFIG,
    READING_END_CUE_CONFIG,
    createSoundCues,
    renderParagraphCueSamples,
    renderReadingEndCueSamples
} from "../../src/js/app.sound-cues.js"

function createContextClass({ state = "running", resumeSucceeds = true, endDelayMs = 2 } = {}) {
    const instances = []
    class FakeAudioContext {
        constructor() {
            this.state = state
            this.sampleRate = 48000
            this.destination = {}
            this.bufferCount = 0
            this.sources = []
            this.closed = false
            instances.push(this)
        }
        createBuffer(channels, length, sampleRate) {
            this.bufferCount++
            const data = new Float32Array(length)
            return {
                length,
                sampleRate,
                duration: length / sampleRate,
                copyToChannel(samples) { data.set(samples) },
                getChannelData() { return data }
            }
        }
        createBufferSource() {
            const source = {
                buffer: null,
                onended: null,
                started: false,
                stopped: false,
                connected: false,
                connect() { source.connected = true },
                disconnect() { },
                start() {
                    source.started = true
                    source.timer = setTimeout(() => {
                        if (!source.stopped && source.onended) source.onended({})
                    }, endDelayMs)
                },
                stop() {
                    source.stopped = true
                    clearTimeout(source.timer)
                }
            }
            this.sources.push(source)
            return source
        }
        resume() {
            if (resumeSucceeds) this.state = "running"
            return Promise.resolve()
        }
        close() {
            this.closed = true
            this.state = "closed"
            return Promise.resolve()
        }
    }
    FakeAudioContext.instances = instances
    return FakeAudioContext
}

test("renders a short, soft, faded blip followed by silence", () => {
    const rate = 48000
    const samples = renderParagraphCueSamples(rate)
    const noteMs = PARAGRAPH_CUE_CONFIG.notes[0].durationMs
    const totalSamples = Math.ceil(rate * (noteMs + PARAGRAPH_CUE_CONFIG.gapMs) / 1000)
    const soundSamples = Math.round(rate * noteMs / 1000)

    assert.equal(samples.length, totalSamples)
    let peak = 0
    for (let i = 0; i < soundSamples; i++) peak = Math.max(peak, Math.abs(samples[i]))
    assert.ok(peak > 0.02, "the cue must be audible")
    assert.ok(peak <= PARAGRAPH_CUE_CONFIG.peakGain + 1e-6, "the cue must stay below its low peak level")
    assert.ok(Math.abs(samples[0]) < 1e-4, "the envelope starts from silence")
    assert.ok(Math.abs(samples[soundSamples - 1]) < 0.001, "the tone fades out before the gap")
    for (let i = soundSamples; i < samples.length; i++) {
        assert.equal(samples[i], 0, "the trailing gap must be silent")
    }
})

test("renders the reading-end cue as two faded descending notes with a silent gap", () => {
    const rate = 48000
    const [first, second] = READING_END_CUE_CONFIG.notes
    assert.ok(first.frequencyHz > second.frequencyHz, "the closing motif descends")
    const samples = renderReadingEndCueSamples(rate)
    const firstSamples = Math.round(rate * first.durationMs / 1000)
    const gapSamples = Math.round(rate * READING_END_CUE_CONFIG.noteGapMs / 1000)
    const secondSamples = Math.round(rate * second.durationMs / 1000)
    const totalSamples = Math.ceil(rate * (
        first.durationMs + second.durationMs + READING_END_CUE_CONFIG.noteGapMs + READING_END_CUE_CONFIG.gapMs
    ) / 1000)

    assert.equal(samples.length, totalSamples)
    assert.equal(firstSamples + gapSamples + secondSamples, totalSamples)

    const peaks = [0, 1].map(index => {
        const start = index === 0 ? 0 : firstSamples + gapSamples
        const count = index === 0 ? firstSamples : secondSamples
        let peak = 0
        for (let i = start; i < start + count; i++) peak = Math.max(peak, Math.abs(samples[i]))
        return peak
    })
    for (const peak of peaks) {
        assert.ok(peak > 0.02, "both notes must be audible")
        assert.ok(peak <= READING_END_CUE_CONFIG.peakGain + 1e-6, "both notes stay at the low peak level")
    }
    assert.ok(Math.abs(samples[firstSamples - 1]) < 0.001, "the first note fades to silence")
    for (let i = firstSamples; i < firstSamples + gapSamples; i++) {
        assert.equal(samples[i], 0, "the gap between notes must be silent")
    }
    assert.ok(Math.abs(samples[firstSamples + gapSamples]) < 1e-4, "the second note starts from silence")
    assert.ok(Math.abs(samples[totalSamples - 1]) < 0.001, "the closing note fades to silence")
})

test("stays silent and resolves false without Web Audio support", async () => {
    const cue = createSoundCues({ getWindow: () => ({}) })
    assert.equal(await cue.unlock(), false)
    assert.equal(await cue.play(), false)
    assert.doesNotThrow(() => cue.stop())
    assert.doesNotThrow(() => cue.dispose())
})

test("does not try to play while the audio context is blocked", async () => {
    const AudioContext = createContextClass({ state: "suspended", resumeSucceeds: false })
    const cue = createSoundCues({ getWindow: () => ({ AudioContext }) })

    assert.equal(await cue.unlock(), false)
    assert.equal(await cue.play(), false)
    assert.equal(AudioContext.instances.length, 1)
    assert.equal(AudioContext.instances[0].sources.length, 0)
})

test("unlock resumes the context, and playback resolves only after the source ends", async () => {
    const AudioContext = createContextClass({ state: "suspended", endDelayMs: 5 })
    const cue = createSoundCues({ getWindow: () => ({ AudioContext }) })

    assert.equal(await cue.unlock(), true)
    assert.equal(AudioContext.instances[0].state, "running")

    const first = await cue.play()
    const second = await cue.play()
    assert.equal(first, true)
    assert.equal(second, true)
    assert.equal(AudioContext.instances[0].sources.length, 2)
    assert.equal(AudioContext.instances[0].bufferCount, 1, "the rendered buffer is reused")
    assert.equal(AudioContext.instances[0].sources.every(source => source.started && source.connected), true)
})

test("each cue kind keeps its own buffer and kind-specific stop leaves the other one playing", async () => {
    const AudioContext = createContextClass({ endDelayMs: 30 })
    const cue = createSoundCues({ getWindow: () => ({ AudioContext }) })

    assert.equal(await cue.play(), true)
    const endPending = cue.playReadingEnd()
    await new Promise(resolve => setTimeout(resolve, 5))
    const context = AudioContext.instances[0]
    assert.equal(context.bufferCount, 2, "paragraph and reading-end buffers are distinct and cached")
    assert.equal(context.sources.length, 2)
    assert.equal(context.sources[1].started, true)

    cue.stop("paragraph")
    assert.equal(context.sources[1].stopped, false, "stopping the paragraph cue does not cut the end cue")
    cue.stop("reading-end")
    assert.equal(await endPending, false)
    assert.equal(context.sources[1].stopped, true)
    cue.dispose()
})

test("a failing timer makes play resolve false instead of rejecting or starting the source", async () => {
    const AudioContext = createContextClass({ endDelayMs: 200 })
    const cue = createSoundCues({
        getWindow: () => ({ AudioContext }),
        setTimeout() { throw new TypeError("Illegal invocation") },
        clearTimeout() { }
    })

    assert.equal(await cue.play(), false)
    assert.equal(AudioContext.instances[0].sources[0].started, false)
    assert.doesNotThrow(() => cue.dispose())
})

test("stop resolves a pending playback as false and dispose closes the context", async () => {
    const AudioContext = createContextClass({ endDelayMs: 200 })
    const cue = createSoundCues({ getWindow: () => ({ AudioContext }) })

    const pending = cue.play()
    await new Promise(resolve => setTimeout(resolve, 5))
    cue.stop()
    assert.equal(await pending, false)
    assert.equal(AudioContext.instances[0].sources[0].stopped, true)

    cue.dispose()
    assert.equal(AudioContext.instances[0].closed, true)
})
