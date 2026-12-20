import test from "node:test"
import assert from "node:assert/strict"
import {
    FakeMediaDevices,
    FakeSpeechSynthesis,
    chromeList,
    createHarness,
    delay,
    loadApp,
    makeApp,
    output,
    waitFor
} from "../helpers/fakes.js"

const HEADSET = { deviceId: "bt-1", label: "Headset BT", groupId: "g-bt" }

const withoutHeadset = () => chromeList().filter(d => d.deviceId !== "bt-1")
const sentence = tag => `${tag} `.repeat(40).trim() + "."
const threeChunkText = () => [sentence("A1"), sentence("B2"), sentence("C3")].join(" ")

function harness(options = {}) {
    return createHarness(options)
}

function targetHarness({ list, appOverrides, ...rest } = {}) {
    return harness({
        mediaDevices: new FakeMediaDevices(list || withoutHeadset()),
        appOverrides: { outputTarget: HEADSET, outputWaitSeconds: 5, ...appOverrides },
        ...rest
    })
}

async function untilIdleWith(h, completedCount) {
    await waitFor(
        () => h.engine.playbackState === "idle" && h.synth.completed.length >= completedCount,
        { message: `playback to finish with ${completedCount} completed chunk(s)` }
    )
}

test("each utterance uses the voice and speed current at playback time", async t => {
    const voiceA = { name: "Voz A", lang: "pt-BR" }
    const voiceB = { name: "Voz B", lang: "en-US" }
    const h = harness({ appOverrides: { voice: voiceA, speed: 1.4 } })
    t.after(h.dispose)

    await h.engine.speakText("Primeira fala.")
    await untilIdleWith(h, 1)

    const first = h.synth.log.filter(entry => !entry.probe)[0]
    assert.equal(first.rate, 1.4)
    assert.equal(first.voice, voiceA)

    h.app.voice = voiceB
    h.app.speed = 0.8
    await h.engine.speakText("Second speech.")
    await untilIdleWith(h, 2)

    const second = h.synth.log.filter(entry => !entry.probe)[1]
    assert.equal(second.rate, 0.8)
    assert.equal(second.voice, voiceB)
})

test("transient speech errors are retried once per chunk and recover automatically", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = harness({ synth, engineTiming: { retryBaseMs: 5, retryMaxMs: 10 } })
    t.after(h.dispose)

    const text = threeChunkText()
    const [c1, c2, c3] = h.splitSpeechChunks(text)
    let c2Attempts = 0
    let c3Attempts = 0
    synth.behavior = entry => {
        if (entry.probe) return "ok"
        if (entry.text === c2 && c2Attempts++ === 0) return "synthesis-failed"
        if (entry.text === c3 && c3Attempts++ === 0) return "network"
        return "ok"
    }

    await h.engine.speakText(text)
    await untilIdleWith(h, 3)

    assert.deepEqual(synth.completed, [c1, c2, c3])
    assert.equal(synth.spoken.filter(x => x === c2).length, 2)
    assert.equal(synth.spoken.filter(x => x === c3).length, 2, "retry budget resets after each successful chunk")
    assert.equal(h.app.outputNotice, null)
})

test("persistent transient errors fail after one automatic retry and offer manual retry", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = harness({ synth, engineTiming: { retryBaseMs: 5, retryMaxMs: 10 } })
    t.after(h.dispose)

    let fail = true
    synth.behavior = entry => (!entry.probe && fail ? "synthesis-failed" : "ok")

    await h.engine.speakText("Fala que falha.")
    await waitFor(
        () => h.app.outputNotice && h.app.outputNotice.kind === "error" && h.engine.playbackState === "idle",
        { message: "error notice after automatic retry" }
    )

    assert.equal(synth.spoken.filter(x => x === "Fala que falha.").length, 2, "initial attempt plus one automatic retry")
    assert.equal(h.app.outputNotice.canRetry, true)
    assert.deepEqual(synth.completed, [])

    fail = false
    h.appConfig.methods.retryFailedSpeech.call({})
    await untilIdleWith(h, 1)
    assert.deepEqual(synth.completed, ["Fala que falha."])
    assert.equal(h.app.outputNotice, null)
})

test("permanent speech errors are not retried automatically", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = harness({ synth, engineTiming: { retryBaseMs: 5, retryMaxMs: 10 } })
    t.after(h.dispose)

    synth.behavior = entry => (!entry.probe ? "voice-unavailable" : "ok")

    await h.engine.speakText("Voz indisponível.")
    await waitFor(
        () => h.app.outputNotice && h.app.outputNotice.kind === "error" && h.engine.playbackState === "idle",
        { message: "permanent error notice" }
    )

    assert.equal(synth.spoken.filter(x => x === "Voz indisponível.").length, 1)
    assert.equal(h.app.outputNotice.canRetry, true)
})

test("stopping during a pending automatic retry cancels it without speaking again", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = harness({ synth, engineTiming: { retryBaseMs: 80, retryMaxMs: 160 } })
    t.after(h.dispose)

    synth.behavior = entry => (!entry.probe ? "network-timeout" : "ok")

    await h.engine.speakText("Cancela.")
    await waitFor(() => h.engine.playbackState === "retrying", { message: "waiting for automatic retry" })

    h.services.abort()
    await delay(180)

    assert.equal(synth.spoken.filter(x => x === "Cancela.").length, 1)
    assert.equal(h.engine.playbackState, "idle")
    assert.equal(h.app.outputNotice, null)
})

test("1. output ready: speaks right away after a readiness probe, with no notice", async t => {
    const h = harness()
    t.after(h.dispose)

    await h.engine.speakText("Hello there. General Kenobi.")
    await untilIdleWith(h, 1)

    assert.deepEqual(h.synth.spoken, ["Hello there. General Kenobi."])
    assert.equal(h.synth.log[0].probe, true, "the probe must run before any audible utterance")
    assert.equal(h.app.outputNotice, null)
})

test("2/11. target missing: waits, speaks nothing audible, and explains why", async t => {
    const h = targetHarness()
    t.after(h.dispose)

    await h.engine.speakText("Waiting for the headset.")
    await waitFor(() => h.engine.playbackState === "waiting", { message: "waiting state" })
    await delay(60)

    assert.deepEqual(h.synth.spoken, [])
    assert.equal(h.synth.probes.length, 0, "identity gate must come before touching the speech engine")
    assert.equal(h.app.outputNotice.kind, "waiting")
    assert.match(h.app.outputNotice.message, /Headset BT/)
    assert.equal(h.engine.isActive(), true, "a waiting request counts as active (blocks focus auto-speak)")
})

test("3. headset connects while waiting: starts automatically with the full text", async t => {
    const h = targetHarness()
    t.after(h.dispose)

    await h.engine.speakText("Full text after connecting.")
    await waitFor(() => h.engine.playbackState === "waiting")

    h.mediaDevices.setDevices(chromeList({ defaultOf: "headset" }))
    await untilIdleWith(h, 1)

    assert.deepEqual(h.synth.spoken, ["Full text after connecting."])
    assert.equal(h.app.outputNotice, null, "the waiting notice is cleared once playback starts")
})

test("9. device present but not the system default: keeps waiting and says so; speaks after the switch", async t => {
    const h = targetHarness({ list: chromeList({ defaultOf: "speakers" }) })
    t.after(h.dispose)

    await h.engine.speakText("Route me to the headset.")
    await waitFor(() => h.engine.playbackState === "waiting")
    assert.match(h.app.outputNotice.message, /saída padrão/)
    assert.deepEqual(h.synth.spoken, [])

    h.mediaDevices.setDevices(chromeList({ defaultOf: "headset" }))
    await untilIdleWith(h, 1)
    assert.deepEqual(h.synth.spoken, ["Route me to the headset."])
})

test("10. listed but not ready: waits for the probe instead of trusting the device list", async t => {
    let deviceReady = false
    const synth = new FakeSpeechSynthesis()
    synth.behavior = () => (deviceReady ? "ok" : "audio-hardware")
    const h = harness({ synth, appOverrides: { outputWaitSeconds: 5 } })
    t.after(h.dispose)

    await h.engine.speakText("Only when ready.")
    await waitFor(() => h.engine.playbackState === "waiting")
    await delay(80)
    assert.deepEqual(synth.spoken, [], "no audible utterance while the output reports an error")
    assert.ok(synth.probes.length >= 2, "retried with backoff")

    deviceReady = true
    await untilIdleWith(h, 1)
    assert.deepEqual(synth.spoken, ["Only when ready."])
})

test("6. timeout (notify): blocks without playing, then plays on default only on explicit action", async t => {
    const h = targetHarness({ appOverrides: { outputWaitSeconds: 0.15, outputPolicy: "notify" } })
    t.after(h.dispose)

    await h.engine.speakText("Do not play silently.")
    await waitFor(() => h.engine.playbackState === "blocked", { message: "blocked state" })

    assert.deepEqual(h.synth.spoken, [])
    assert.equal(h.app.outputNotice.kind, "timeout")
    assert.equal(h.app.outputNotice.canPlayDefault, true)
    assert.equal(h.engine.isActive(), false)

    h.engine.playOnDefault()
    await untilIdleWith(h, 1)
    assert.deepEqual(h.synth.spoken, ["Do not play silently."])
    assert.equal(h.app.outputNotice.kind, "fallback")
})

test("6. timeout (default policy): falls back to the default output and keeps a visible notice", async t => {
    const h = targetHarness({ appOverrides: { outputWaitSeconds: 0.15, outputPolicy: "default" } })
    t.after(h.dispose)

    await h.engine.speakText("Fallback text.")
    await untilIdleWith(h, 1)

    assert.deepEqual(h.synth.spoken, ["Fallback text."])
    assert.equal(h.app.outputNotice.kind, "fallback")
    assert.match(h.app.outputNotice.message, /saída padrão/)
})

test("6. timeout (cancel policy): cancels and tells the user", async t => {
    const h = targetHarness({ appOverrides: { outputWaitSeconds: 0.15, outputPolicy: "cancel" } })
    t.after(h.dispose)

    await h.engine.speakText("Never spoken.")
    await waitFor(() => h.app.outputNotice && h.app.outputNotice.kind === "cancelled")

    assert.equal(h.engine.playbackState, "idle")
    assert.deepEqual(h.synth.spoken, [])
})

test("7. simultaneous requests: only the last one is spoken, once", async t => {
    const h = harness()
    t.after(h.dispose)

    h.engine.speakText("First request.")
    h.engine.speakText("Second request.")
    await h.engine.speakText("Third request.")
    await untilIdleWith(h, 1)
    await delay(60)

    assert.deepEqual(h.synth.spoken, ["Third request."])
    assert.deepEqual(h.synth.completed, ["Third request."])
})

test("7. a new request replaces one that is still waiting", async t => {
    const h = targetHarness()
    t.after(h.dispose)

    await h.engine.speakText("Old text.")
    await waitFor(() => h.engine.playbackState === "waiting")
    await h.engine.speakText("New text.")
    await waitFor(() => h.engine.playbackState === "waiting")

    h.mediaDevices.setDevices(chromeList({ defaultOf: "headset" }))
    await untilIdleWith(h, 1)
    await delay(60)

    assert.deepEqual(h.synth.spoken, ["New text."])
})

test("8. cancelling a pending request stops the wait for good", async t => {
    const h = targetHarness({ appOverrides: { outputWaitSeconds: 0 } })
    t.after(h.dispose)

    await h.engine.speakText("Cancel me.")
    await waitFor(() => h.engine.playbackState === "waiting")

    h.engine.abort()
    assert.equal(h.engine.playbackState, "idle")
    assert.equal(h.app.outputNotice, null)
    assert.equal(h.engine.waitController, null)

    h.mediaDevices.setDevices(chromeList({ defaultOf: "headset" }))
    await delay(150)
    assert.deepEqual(h.synth.spoken, [], "a cancelled request must not start when the device appears")
})

test("playOnDefault while still waiting speaks now and ends the wait", async t => {
    const h = targetHarness()
    t.after(h.dispose)

    await h.engine.speakText("Impatient user.")
    await waitFor(() => h.engine.playbackState === "waiting")

    h.engine.playOnDefault()
    await untilIdleWith(h, 1)
    assert.deepEqual(h.synth.spoken, ["Impatient user."])
})

test("4/5. headset lost mid-speech: pauses, then resumes from the interrupted chunk without repeating heard text", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = harness({
        synth,
        mediaDevices: new FakeMediaDevices(chromeList({ defaultOf: "headset" })),
        appOverrides: { outputTarget: HEADSET, outputWaitSeconds: 5 }
    })
    t.after(h.dispose)

    const text = threeChunkText()
    const [c1, c2, c3] = h.splitSpeechChunks(text)
    assert.equal(h.splitSpeechChunks(text).length, 3)

    let c2Attempts = 0
    synth.behavior = entry => (!entry.probe && entry.text === c2 && c2Attempts++ === 0 ? "hang" : "ok")

    await h.engine.speakText(text)
    await waitFor(() => synth.spoken.length === 2 && h.engine.playbackState === "speaking", { message: "speaking chunk 2" })
    assert.deepEqual(synth.completed, [c1])

    h.mediaDevices.setDevices(chromeList({ defaultOf: "speakers" }).filter(d => d.deviceId !== "bt-1"))
    await waitFor(() => h.engine.playbackState === "waiting", { message: "waiting after disconnect" })
    assert.deepEqual(synth.completed, [c1], "nothing more is spoken on the wrong device")
    const spokenWhileAway = synth.spoken.length

    h.mediaDevices.setDevices(chromeList({ defaultOf: "headset" }))
    await untilIdleWith(h, 3)

    assert.deepEqual(synth.completed, [c1, c2, c3])
    assert.deepEqual(synth.spoken, [c1, c2, c2, c3], "only the interrupted chunk is repeated")
    assert.equal(synth.spoken.length, spokenWhileAway + 2)
})

test("4. audio-hardware error mid-speech is recovered on the same chunk", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = harness({ synth, appOverrides: { outputWaitSeconds: 5 } })
    t.after(h.dispose)

    const text = threeChunkText()
    const [c1, c2, c3] = h.splitSpeechChunks(text)
    let c2Attempts = 0
    synth.behavior = entry => (!entry.probe && entry.text === c2 && c2Attempts++ === 0 ? "audio-hardware" : "ok")

    await h.engine.speakText(text)
    await untilIdleWith(h, 3)

    assert.deepEqual(synth.completed, [c1, c2, c3])
    assert.deepEqual(synth.spoken, [c1, c2, c2, c3])
})

test("4. gives up with a visible error after repeated unrecoverable failures", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = harness({ synth, appOverrides: { outputWaitSeconds: 5 } })
    t.after(h.dispose)

    const text = threeChunkText()
    const [c1, c2] = h.splitSpeechChunks(text)
    synth.behavior = entry => (!entry.probe && entry.text === c2 ? "audio-hardware" : "ok")

    await h.engine.speakText(text)
    await waitFor(() => h.app.outputNotice && h.app.outputNotice.kind === "error", { timeout: 5000, message: "error notice" })

    assert.equal(h.engine.playbackState, "idle")
    assert.deepEqual(synth.completed, [c1])
    assert.equal(synth.spoken.filter(x => x === c2).length, 4, "initial attempt plus three recoveries")
})

test("4. a silent stall (no events at all) is detected and the chunk is retried once", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = harness({
        synth,
        engineTiming: { msPerChar: 0.01, stallMinMs: 60, stallGraceMs: 10 }
    })
    t.after(h.dispose)

    const text = threeChunkText()
    const [c1, c2, c3] = h.splitSpeechChunks(text)
    let c2Attempts = 0
    synth.behavior = entry => (!entry.probe && entry.text === c2 && c2Attempts++ === 0 ? "hang" : "ok")

    await h.engine.speakText(text)
    await untilIdleWith(h, 3)

    assert.deepEqual(synth.completed, [c1, c2, c3])
    assert.deepEqual(synth.spoken, [c1, c2, c2, c3])
})

test("12. microphone permission denied: degrades to the readiness probe and still speaks", async t => {
    const hidden = [output("default", "", "")]
    const h = harness({
        mediaDevices: new FakeMediaDevices(hidden),
        appOverrides: { outputTarget: HEADSET, outputWaitSeconds: 5 }
    })
    t.after(h.dispose)

    h.mediaDevices.getUserMediaImpl = async () => {
        const error = new Error("denied")
        error.name = "NotAllowedError"
        throw error
    }
    const result = await h.monitor.requestPermission()
    assert.equal(result.ok, false)
    assert.equal(h.monitor.snapshot().permission, "denied")

    await h.engine.speakText("Still speaks.")
    await untilIdleWith(h, 1)
    assert.deepEqual(h.synth.spoken, ["Still speaks."])
    assert.ok(h.synth.probes.length >= 1)
})

test("a device change invalidates the cached probe; unchanged conditions reuse it", async t => {
    const h = harness()
    t.after(h.dispose)

    await h.engine.speakText("One.")
    await untilIdleWith(h, 1)
    await h.engine.speakText("Two.")
    await untilIdleWith(h, 2)
    assert.equal(h.synth.probes.length, 1, "second request reuses the fresh probe")

    h.mediaDevices.dispatchEvent(new Event("devicechange"))
    await delay(40)
    await h.engine.speakText("Three.")
    await untilIdleWith(h, 3)
    assert.equal(h.synth.probes.length, 2, "devicechange forces a new probe")
})

test("blank content is ignored and abort is idempotent", async t => {
    const h = harness()
    t.after(h.dispose)

    await h.engine.speakText("   ")
    assert.equal(h.engine.playbackState, "idle")
    h.engine.abort()
    h.engine.abort()
    assert.equal(h.engine.playbackState, "idle")
    assert.deepEqual(h.synth.log, [])
})

test("services wiring: useApp publishes the output snapshot, target changes propagate, dispose cleans up", async t => {
    const loaded = loadApp({ mediaDevices: new FakeMediaDevices(chromeList()) })
    const app = makeApp()

    loaded.services.useApp(app)
    await waitFor(() => app.outputInfo && app.outputInfo.supported && app.outputInfo.outputs.length === 2, { message: "output snapshot" })
    assert.equal(app.outputInfo.permission, "granted")

    loaded.services.setOutputTarget(HEADSET)
    assert.equal(app.outputInfo.target.label, "Headset BT")
    assert.equal(app.outputInfo.targetStatus.reason, "not-default")

    loaded.services.dispose()
    assert.equal(app.playbackState, "idle")
})
