import test from "node:test"
import assert from "node:assert/strict"
import {
    FakeSpeechSynthesis,
    createFakeCueAudioContextClass,
    createHarness,
    delay,
    waitFor
} from "../helpers/fakes.js"
import {
    PARAGRAPH_CUE_CONFIG,
    READING_END_CUE_CONFIG
} from "../../src/js/app.sound-cues.js"

const SAMPLE_RATE = 48000

function cueLength(config) {
    const notesMs = config.notes.reduce((sum, note) => sum + note.durationMs, 0)
    const gapsMs = config.noteGapMs * Math.max(0, config.notes.length - 1)
    return Math.ceil(SAMPLE_RATE * (notesMs + gapsMs + config.gapMs) / 1000)
}

const PARAGRAPH_LENGTH = cueLength(PARAGRAPH_CUE_CONFIG)
const END_LENGTH = cueLength(READING_END_CUE_CONFIG)

function classify(source) {
    return source.buffer.length === END_LENGTH ? "end" : "paragraph"
}

test("plays one completion cue after the last queue item, even after short items with no paragraph cue", async t => {
    const events = []
    const AudioContext = createFakeCueAudioContextClass({
        onStart: source => events.push(classify(source))
    })
    const synth = new FakeSpeechSynthesis()
    synth.behavior = entry => {
        if (!entry.probe) events.push("speak:" + entry.text)
        return "ok"
    }
    const h = createHarness({ synth, audioContext: AudioContext })
    t.after(h.dispose)

    h.queue.enqueue("Primeiro.")
    h.queue.enqueue("Segundo.")
    h.queue.enqueue("Terceiro.")
    await waitFor(
        () => h.synth.completed.length === 3 && AudioContext.starts.length === 1,
        { message: "queue completion with one end cue" }
    )

    assert.equal(AudioContext.starts[0].buffer.length, END_LENGTH)
    assert.notEqual(END_LENGTH, PARAGRAPH_LENGTH)
    assert.deepEqual(events, [
        "speak:Primeiro.",
        "speak:Segundo.",
        "speak:Terceiro.",
        "end"
    ])
})

test("completion cue is distinct from paragraph cues and never replaces them between items", async t => {
    const events = []
    const AudioContext = createFakeCueAudioContextClass({
        onStart: source => events.push(classify(source))
    })
    const synth = new FakeSpeechSynthesis()
    synth.behavior = entry => {
        if (!entry.probe) events.push("speak:" + entry.text)
        return "ok"
    }
    const h = createHarness({
        synth,
        audioContext: AudioContext,
        engineTiming: { paragraphCueMinSpeechMs: 0 }
    })
    t.after(h.dispose)

    h.queue.enqueue("Primeiro.")
    h.queue.enqueue("Segundo.")
    await waitFor(
        () => AudioContext.starts.length === 2 && h.app.queueItems.every(item => item.status === "done"),
        { message: "paragraph cue and end cue" }
    )

    assert.deepEqual(AudioContext.starts.map(classify), ["paragraph", "end"])
    assert.deepEqual(events, [
        "speak:Primeiro.",
        "paragraph",
        "speak:Segundo.",
        "end"
    ])
})

test("a single-item queue also gets the completion cue at the end", async t => {
    const AudioContext = createFakeCueAudioContextClass()
    const h = createHarness({ audioContext: AudioContext })
    t.after(h.dispose)

    h.queue.enqueue("Único.")
    await waitFor(
        () => h.synth.completed.length === 1 && AudioContext.starts.length === 1,
        { message: "single queue item end cue" }
    )

    assert.deepEqual(AudioContext.starts.map(classify), ["end"])
})

test("a standalone immediate reading gets the completion cue without needing queue items", async t => {
    const AudioContext = createFakeCueAudioContextClass()
    const h = createHarness({ audioContext: AudioContext })
    t.after(h.dispose)

    await h.engine.speakText("Leitura avulsa.")
    await waitFor(
        () => h.synth.completed.length === 1 && AudioContext.starts.length === 1,
        { message: "standalone reading end cue" }
    )

    assert.equal(h.app.queueItems.length, 0)
    assert.deepEqual(AudioContext.starts.map(classify), ["end"])
})

test("a standalone reading followed by a pending queue item hands off without an end cue", async t => {
    const events = []
    const AudioContext = createFakeCueAudioContextClass({
        onStart: source => events.push(classify(source))
    })
    const synth = new FakeSpeechSynthesis()
    synth.behavior = entry => {
        if (entry.probe) return "ok"
        events.push("speak:" + entry.text)
        return entry.text === "Avulsa." ? "hang" : "ok"
    }
    const h = createHarness({
        synth,
        audioContext: AudioContext,
        appOverrides: { paragraphCue: true, readingEndCue: true }
    })
    t.after(h.dispose)

    await h.engine.speakText("Avulsa.")
    await waitFor(
        () => h.engine.playbackState === "speaking" && h.synth.spoken.includes("Avulsa."),
        { message: "standalone reading speaking" }
    )
    h.queue.enqueue("Pendente.")
    await delay(20)
    assert.equal(h.synth.spoken.includes("Pendente."), false, "pending item waits for the standalone reading")

    const handle = h.synth.current
    handle.finish()
    handle.utterance.onend({})
    await waitFor(
        () => h.synth.completed.includes("Pendente.") && AudioContext.starts.length === 1,
        { message: "pending item and end cue" }
    )

    assert.deepEqual(AudioContext.starts.map(classify), ["end"])
    assert.deepEqual(events, ["speak:Avulsa.", "speak:Pendente.", "end"])
})

test("does not cue when the last item fails", async t => {
    const AudioContext = createFakeCueAudioContextClass()
    const synth = new FakeSpeechSynthesis()
    synth.behavior = entry => (entry.probe ? "ok" : "voice-unavailable")
    const h = createHarness({ synth, audioContext: AudioContext })
    t.after(h.dispose)

    h.queue.enqueue("Falha.")
    await waitFor(
        () => Boolean(h.app.outputNotice) && h.engine.playbackState === "idle",
        { message: "failure notice" }
    )
    await delay(30)

    assert.equal(AudioContext.starts.length, 0)
})

test("does not cue while paused or when stopped", async t => {
    const AudioContext = createFakeCueAudioContextClass()
    const synth = new FakeSpeechSynthesis()
    synth.behavior = entry => (entry.probe ? "ok" : "hang")
    const h = createHarness({ synth, audioContext: AudioContext })
    t.after(h.dispose)

    h.queue.enqueue("Leitura longa.")
    await waitFor(() => h.engine.playbackState === "speaking", { message: "speech speaking" })

    assert.equal(h.queue.pauseQueue(), true)
    await delay(40)
    assert.equal(AudioContext.starts.length, 0)

    h.services.abort()
    await delay(30)
    assert.equal(AudioContext.starts.length, 0)
})

test("starting a new reading during the end cue stops it so it never overlaps speech", async t => {
    const AudioContext = createFakeCueAudioContextClass({ endDelayMs: 150 })
    const synth = new FakeSpeechSynthesis()
    synth.behavior = entry => {
        if (entry.probe) return "ok"
        if (entry.text === "Outro.") return "hang"
        return "ok"
    }
    const h = createHarness({ synth, audioContext: AudioContext })
    t.after(h.dispose)

    h.queue.enqueue("Primeiro.")
    await waitFor(
        () => AudioContext.starts.length === 1 && h.app.queueItems.every(item => item.status === "done"),
        { message: "end cue after first reading" }
    )
    const endSource = AudioContext.starts[0]
    assert.equal(classify(endSource), "end")

    h.queue.enqueue("Outro.")
    await waitFor(
        () => h.synth.spoken.includes("Outro.") && h.engine.playbackState === "speaking",
        { message: "new reading speaking" }
    )

    assert.equal(endSource.stopped, true)
    assert.equal(AudioContext.starts.length, 1, "the new run does not start an end cue before finishing")
    h.services.abort()
})

test("disabling the completion setting suppresses only the end cue", async t => {
    const AudioContext = createFakeCueAudioContextClass()
    const synth = new FakeSpeechSynthesis()
    const h = createHarness({
        synth,
        audioContext: AudioContext,
        appOverrides: { paragraphCue: true, readingEndCue: false },
        engineTiming: { paragraphCueMinSpeechMs: 0 }
    })
    t.after(h.dispose)

    h.queue.enqueue("Primeiro.")
    h.queue.enqueue("Segundo.")
    await waitFor(
        () => h.app.queueItems.every(item => item.status === "done") && AudioContext.starts.length === 1,
        { message: "paragraph cue without end cue" }
    )
    await delay(30)

    assert.deepEqual(AudioContext.starts.map(classify), ["paragraph"])
})

test("preview unlocks a suspended context and plays the completion cue without starting speech", async t => {
    const AudioContext = createFakeCueAudioContextClass({ state: "suspended" })
    const h = createHarness({ audioContext: AudioContext })
    t.after(h.dispose)

    assert.equal(await h.services.previewReadingEndCue(), true)
    assert.equal(AudioContext.instances[0].state, "running")
    assert.deepEqual(AudioContext.starts.map(classify), ["end"])
    assert.equal(h.synth.spoken.length, 0)
})

test("completion setting defaults to on, inherits an explicit paragraph-cue opt-out, toggles and persists", t => {
    const h = createHarness()
    t.after(h.dispose)
    Object.assign(h.app, h.appConfig.methods)

    assert.equal(h.appConfig.data().readingEndCue, true)

    h.storage.set("speech_paragraph_cue", "false")
    assert.equal(h.appConfig.data().readingEndCue, false, "upgrading a silenced user stays silent")

    h.storage.set("speech_reading_end_cue", "true")
    assert.equal(h.appConfig.data().readingEndCue, true, "an explicit choice overrides the inherited value")

    h.storage.set("speech_reading_end_cue", "false")
    assert.equal(h.appConfig.data().readingEndCue, false)

    h.app.readingEndCue = true
    h.app.toggleReadingEndCue()
    assert.equal(h.app.readingEndCue, false)
    assert.equal(h.storage.get("speech_reading_end_cue"), "false")
    h.app.toggleReadingEndCue()
    assert.equal(h.app.readingEndCue, true)
    assert.equal(h.storage.get("speech_reading_end_cue"), "true")

    h.appConfig.watch.readingEndCue.call({}, false)
    assert.equal(h.storage.get("speech_reading_end_cue"), "false")
})
