import test from "node:test"
import assert from "node:assert/strict"
import {
    FakeMediaDevices,
    FakeSpeechSynthesis,
    chromeList,
    createFakeCueAudioContextClass,
    createHarness,
    delay,
    waitFor
} from "../helpers/fakes.js"

async function waitQueueFinished(h, count) {
    await waitFor(
        () => h.synth.completed.length === count && h.app.queueItems.every(item => item.status === "done"),
        { message: `queue to finish ${count} item(s)` }
    )
}

test("cues only the transitions after the first item, before speech starts", async t => {
    const events = []
    const AudioContext = createFakeCueAudioContextClass({ onStart: () => events.push("cue") })
    const synth = new FakeSpeechSynthesis()
    synth.behavior = entry => {
        if (!entry.probe) events.push("speak:" + entry.text)
        return "ok"
    }
    const h = createHarness({
        synth,
        audioContext: AudioContext,
        appOverrides: { readingEndCue: false },
        engineTiming: { paragraphCueMinSpeechMs: 0 }
    })
    t.after(h.dispose)

    h.queue.enqueue("Primeiro.")
    h.queue.enqueue("Segundo.")
    h.queue.enqueue("Terceiro.")
    await waitQueueFinished(h, 3)

    assert.equal(AudioContext.starts.length, 2)
    assert.deepEqual(events, [
        "speak:Primeiro.",
        "cue",
        "speak:Segundo.",
        "cue",
        "speak:Terceiro."
    ])
})

test("the default two-second filter silences rapid short items", async t => {
    const AudioContext = createFakeCueAudioContextClass()
    const h = createHarness({
        audioContext: AudioContext,
        appOverrides: { readingEndCue: false }
    })
    t.after(h.dispose)

    h.queue.enqueue("Um.")
    h.queue.enqueue("Dois.")
    h.queue.enqueue("Três.")
    await waitQueueFinished(h, 3)

    assert.equal(AudioContext.starts.length, 0)
})

test("disabling the setting suppresses cues without affecting playback", async t => {
    const AudioContext = createFakeCueAudioContextClass()
    const h = createHarness({
        audioContext: AudioContext,
        appOverrides: { paragraphCue: false, readingEndCue: false },
        engineTiming: { paragraphCueMinSpeechMs: 0 }
    })
    t.after(h.dispose)

    h.queue.enqueue("Primeiro.")
    h.queue.enqueue("Segundo.")
    await waitQueueFinished(h, 2)

    assert.equal(AudioContext.starts.length, 0)
    assert.deepEqual(h.synth.completed, ["Primeiro.", "Segundo."])
})

test("a blocked audio context omits the cue and lets the queue continue", async t => {
    const AudioContext = createFakeCueAudioContextClass({ state: "suspended" })
    const h = createHarness({
        audioContext: AudioContext,
        appOverrides: { readingEndCue: false },
        engineTiming: { paragraphCueMinSpeechMs: 0 }
    })
    t.after(h.dispose)

    h.queue.enqueue("Primeiro.")
    h.queue.enqueue("Segundo.")
    await waitQueueFinished(h, 2)

    assert.equal(AudioContext.starts.length, 0)
    assert.deepEqual(h.synth.completed, ["Primeiro.", "Segundo."])
})

test("does not cue while waiting for the output and cues once speech is allowed", async t => {
    const events = []
    const AudioContext = createFakeCueAudioContextClass({ onStart: () => events.push("cue") })
    const synth = new FakeSpeechSynthesis()
    synth.behavior = entry => {
        if (!entry.probe) events.push("speak:" + entry.text)
        return "ok"
    }
    const devices = new FakeMediaDevices(chromeList().filter(d => d.deviceId !== "bt-1"))
    const h = createHarness({
        synth,
        mediaDevices: devices,
        audioContext: AudioContext,
        appOverrides: {
            outputTarget: { deviceId: "bt-1", label: "Headset BT", groupId: "g-bt" },
            outputWaitSeconds: 5,
            readingEndCue: false
        },
        engineTiming: { paragraphCueMinSpeechMs: 0 }
    })
    t.after(h.dispose)

    await h.engine.speakText("Próximo.", { cueBeforeStart: true })
    await waitFor(() => h.engine.playbackState === "waiting", { message: "waiting for output" })
    await delay(25)

    assert.equal(AudioContext.starts.length, 0)
    assert.equal(h.synth.spoken.length, 0)

    h.engine.playOnDefault()
    await waitFor(() => h.synth.completed.includes("Próximo."), { message: "speech after choosing default output" })

    assert.equal(AudioContext.starts.length, 1)
    assert.deepEqual(events, ["cue", "speak:Próximo."])
})

test("one cue per item even when the item is spoken in several chunks", async t => {
    const AudioContext = createFakeCueAudioContextClass()
    const h = createHarness({
        audioContext: AudioContext,
        appOverrides: { readingEndCue: false },
        engineTiming: { paragraphCueMinSpeechMs: 0 }
    })
    t.after(h.dispose)

    const sentence = tag => `${tag} `.repeat(40).trim() + "."
    const longItem = [sentence("A1"), sentence("B2"), sentence("C3")].join(" ")
    const chunks = h.splitSpeechChunks(longItem)
    assert.equal(chunks.length, 3)

    h.queue.enqueue("Primeiro.")
    h.queue.enqueue(longItem)
    await waitQueueFinished(h, 4)

    assert.equal(AudioContext.starts.length, 1)
    assert.deepEqual(h.synth.completed, ["Primeiro.", ...chunks])
})

test("pausing while the cue plays cancels the cue and resume speaks without repeating it", async t => {
    const AudioContext = createFakeCueAudioContextClass({ endDelayMs: 80 })
    const h = createHarness({
        audioContext: AudioContext,
        appOverrides: { readingEndCue: false },
        engineTiming: { paragraphCueMinSpeechMs: 0 }
    })
    t.after(h.dispose)

    h.queue.enqueue("Primeiro.")
    h.queue.enqueue("Segundo.")
    await waitFor(() => AudioContext.starts.length === 1, { message: "cue before second item" })
    assert.deepEqual(h.synth.completed, ["Primeiro."])

    assert.equal(h.queue.pauseQueue(), true)
    await delay(110)
    assert.equal(AudioContext.starts.length, 1)
    assert.equal(h.synth.spoken.filter(text => text === "Segundo.").length, 0)

    assert.equal(h.queue.resumeQueue(), true)
    await waitQueueFinished(h, 2)

    assert.equal(AudioContext.starts.length, 1)
    assert.deepEqual(h.synth.completed, ["Primeiro.", "Segundo."])
})

test("stopping while the cue plays cancels it and starts no further speech", async t => {
    const AudioContext = createFakeCueAudioContextClass({ endDelayMs: 80 })
    const h = createHarness({
        audioContext: AudioContext,
        appOverrides: { readingEndCue: false },
        engineTiming: { paragraphCueMinSpeechMs: 0 }
    })
    t.after(h.dispose)

    h.queue.enqueue("Primeiro.")
    h.queue.enqueue("Segundo.")
    await waitFor(() => AudioContext.starts.length === 1, { message: "cue before second item" })

    h.services.abort()
    await delay(110)

    assert.equal(AudioContext.starts.length, 1)
    assert.equal(h.synth.spoken.includes("Segundo."), false)
    assert.equal(h.engine.playbackState, "idle")
    assert.equal(h.app.queueItems.length, 0)
})

test("disabling the setting during a cue stops it without delaying speech", async t => {
    const AudioContext = createFakeCueAudioContextClass({ endDelayMs: 80 })
    const h = createHarness({
        audioContext: AudioContext,
        appOverrides: { readingEndCue: false },
        engineTiming: { paragraphCueMinSpeechMs: 0 }
    })
    t.after(h.dispose)

    h.queue.enqueue("Primeiro.")
    h.queue.enqueue("Segundo.")
    await waitFor(() => AudioContext.starts.length === 1, { message: "cue before second item" })

    h.app.paragraphCue = false
    h.appConfig.watch.paragraphCue.call(h.app, false)
    await waitQueueFinished(h, 2)

    assert.equal(AudioContext.starts.length, 1)
    assert.deepEqual(h.synth.completed, ["Primeiro.", "Segundo."])
    assert.equal(AudioContext.instances[0].sources[0].stopped, true)
})

test("preview unlocks a suspended context and plays the cue without starting speech", async t => {
    const AudioContext = createFakeCueAudioContextClass({ state: "suspended" })
    const h = createHarness({ audioContext: AudioContext })
    t.after(h.dispose)

    assert.equal(await h.services.previewParagraphCue(), true)
    assert.equal(AudioContext.instances[0].state, "running")
    assert.equal(AudioContext.starts.length, 1)
    assert.equal(h.synth.spoken.length, 0)
    assert.equal(h.engine.playbackState, "idle")
})

test("pause, resume and replay of the same item do not repeat its cue", async t => {
    const AudioContext = createFakeCueAudioContextClass()
    const synth = new FakeSpeechSynthesis()
    let secondAttempts = 0
    synth.behavior = entry => {
        if (entry.probe) return "ok"
        if (entry.text === "Segundo.") return secondAttempts++ === 0 ? "hang" : "ok"
        return "ok"
    }
    const h = createHarness({
        synth,
        audioContext: AudioContext,
        appOverrides: { readingEndCue: false },
        engineTiming: { paragraphCueMinSpeechMs: 0 }
    })
    t.after(h.dispose)

    h.queue.enqueue("Primeiro.")
    h.queue.enqueue("Segundo.")
    await waitFor(
        () => AudioContext.starts.length === 1 && h.engine.playbackState === "speaking" &&
            h.synth.spoken.includes("Segundo."),
        { message: "second item speaking with its cue" }
    )

    assert.equal(h.queue.pauseQueue(), true)
    await waitFor(() => h.engine.playbackState === "paused")
    assert.equal(h.queue.resumeQueue(), true)
    await waitQueueFinished(h, 2)

    assert.equal(AudioContext.starts.length, 1)
    assert.deepEqual(h.synth.completed, ["Primeiro.", "Segundo."])
})

test("replaying the current item does not emit a second cue", async t => {
    const AudioContext = createFakeCueAudioContextClass()
    const synth = new FakeSpeechSynthesis()
    let secondAttempts = 0
    synth.behavior = entry => {
        if (entry.probe) return "ok"
        if (entry.text === "Segundo.") return secondAttempts++ === 0 ? "hang" : "ok"
        return "ok"
    }
    const h = createHarness({
        synth,
        audioContext: AudioContext,
        appOverrides: { readingEndCue: false },
        engineTiming: { paragraphCueMinSpeechMs: 0 }
    })
    t.after(h.dispose)

    h.queue.enqueue("Primeiro.")
    h.queue.enqueue("Segundo.")
    await waitFor(
        () => AudioContext.starts.length === 1 && h.engine.playbackState === "speaking" &&
            h.synth.spoken.includes("Segundo."),
        { message: "second item speaking with its cue" }
    )

    assert.equal(h.services.replayCurrentSpeech(), true)
    await waitQueueFinished(h, 2)

    assert.equal(AudioContext.starts.length, 1)
    assert.deepEqual(h.synth.completed, ["Primeiro.", "Segundo."])
})

test("pause time does not count toward the previous item's speech duration", async t => {
    const AudioContext = createFakeCueAudioContextClass()
    const h = createHarness({
        audioContext: AudioContext,
        appOverrides: { readingEndCue: false },
        engineTiming: { paragraphCueMinSpeechMs: 80 }
    })
    t.after(h.dispose)

    h.queue.enqueue("Primeiro.")
    h.queue.enqueue("Segundo.")
    await waitFor(() => h.engine.playbackState === "speaking", { message: "first item speaking" })

    assert.equal(h.queue.pauseQueue(), true)
    await delay(200)
    assert.equal(h.queue.resumeQueue(), true)
    await waitQueueFinished(h, 2)

    assert.equal(AudioContext.starts.length, 0)
})

test("rewinding starts the target silently, then cues its transition to the next item", async t => {
    const AudioContext = createFakeCueAudioContextClass()
    const h = createHarness({
        audioContext: AudioContext,
        appOverrides: { readingEndCue: false },
        engineTiming: { paragraphCueMinSpeechMs: 0 }
    })
    t.after(h.dispose)

    h.queue.enqueue("Primeiro.")
    const second = h.queue.enqueue("Segundo.")
    h.queue.enqueue("Terceiro.")
    await waitQueueFinished(h, 3)
    assert.equal(AudioContext.starts.length, 2)

    const rewind = h.queue.rewindItem(second.item.id)
    assert.equal(rewind.ok, true)
    assert.equal(rewind.started, true)
    await waitFor(
        () => h.synth.completed.length === 5 && h.app.queueItems.every(item => item.status === "done"),
        { message: "rewound items to finish" }
    )

    assert.equal(AudioContext.starts.length, 3)
})

test("paragraph cue setting defaults to on, toggles and persists", t => {
    const h = createHarness()
    t.after(h.dispose)
    Object.assign(h.app, h.appConfig.methods)

    assert.equal(h.appConfig.data().paragraphCue, true)
    assert.equal(h.storage.get("speech_paragraph_cue"), undefined)

    h.app.paragraphCue = true
    h.app.toggleParagraphCue()
    assert.equal(h.app.paragraphCue, false)
    assert.equal(h.storage.get("speech_paragraph_cue"), "false")
    h.app.toggleParagraphCue()
    assert.equal(h.app.paragraphCue, true)
    assert.equal(h.storage.get("speech_paragraph_cue"), "true")

    h.appConfig.watch.paragraphCue.call({}, false)
    assert.equal(h.storage.get("speech_paragraph_cue"), "false")
    assert.equal(h.appConfig.data().paragraphCue, false)
})
