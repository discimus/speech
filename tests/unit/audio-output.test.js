const test = require("node:test")
const assert = require("node:assert/strict")
const {
    AUDIO_PROBE,
    createAudioOutputMonitor,
    findTargetOutput,
    normalizeOutputs,
    resolveSystemDefault
} = require("../../src/js/app.audio-output.js")
const { FAST_TIMING, FakeMediaDevices, chromeList, delay, makeEnv, output, waitFor } = require("../helpers/fakes.js")

const HEADSET = { deviceId: "bt-1", label: "Headset BT", groupId: "g-bt" }

function createMonitor(devices = chromeList(), timing = {}) {
    const mediaDevices = new FakeMediaDevices(devices)
    const monitor = createAudioOutputMonitor({
        timing: { ...FAST_TIMING, ...timing },
        getEnv: () => makeEnv(mediaDevices)
    })
    return { monitor, mediaDevices }
}

test("normalizeOutputs keeps only audio outputs", () => {
    const list = [{ kind: "audioinput", deviceId: "mic" }, output("a", "A", "g"), { kind: "videoinput", deviceId: "cam" }]
    assert.deepEqual(normalizeOutputs(list), [{ deviceId: "a", label: "A", groupId: "g" }])
})

test("resolveSystemDefault uses the virtual default entry (Chromium) or the first output", () => {
    const chromium = normalizeOutputs(chromeList({ defaultOf: "headset" }))
    assert.equal(resolveSystemDefault(chromium).groupId, "g-bt")
    assert.equal(resolveSystemDefault(chromium).label, "Headset BT")

    const firefox = normalizeOutputs([output("x", "Speakers", "g1"), output("y", "Headset", "g2")])
    assert.equal(resolveSystemDefault(firefox).label, "Speakers")
    assert.equal(resolveSystemDefault([]), null)
})

test("findTargetOutput matches by id, then by label, and ignores virtual entries", () => {
    const outputs = normalizeOutputs(chromeList())
    assert.equal(findTargetOutput(outputs, HEADSET).deviceId, "bt-1")
    assert.equal(findTargetOutput(outputs, { deviceId: "renewed-id", label: "Headset BT", groupId: "g-bt" }).deviceId, "bt-1")
    assert.equal(findTargetOutput(outputs, { deviceId: "default", label: "" }), null)
    assert.equal(findTargetOutput(outputs, { deviceId: "gone", label: "Gone" }), null)
})

test("snapshot without a target is available and reports no-target", async () => {
    const { monitor } = createMonitor()
    await monitor.refresh()
    const snap = monitor.snapshot()
    assert.deepEqual(snap.targetStatus, { available: true, reason: "no-target" })
    assert.equal(snap.permission, "granted")
    assert.deepEqual(snap.outputs.map(o => o.label), ["Speakers", "Headset BT"])
    assert.deepEqual(snap.outputs.map(o => o.isDefault), [true, false])
})

test("target states: present but not default, default, and missing are distinguished", async () => {
    const { monitor, mediaDevices } = createMonitor(chromeList({ defaultOf: "speakers" }))
    monitor.setTarget(HEADSET)

    assert.equal((await monitor.checkTarget()).reason, "not-default")

    mediaDevices.setDevices(chromeList({ defaultOf: "headset" }), { emit: false })
    assert.deepEqual(await monitor.checkTarget(), { available: true, reason: "ok" })

    mediaDevices.setDevices(chromeList().filter(d => d.deviceId !== "bt-1"), { emit: false })
    assert.equal((await monitor.checkTarget()).reason, "missing")
})

test("without labels (no permission) the target is unverifiable and does not block", async () => {
    const hidden = [output("default", "", "")]
    const { monitor } = createMonitor(hidden)
    monitor.setTarget(HEADSET)

    const status = await monitor.checkTarget()
    assert.deepEqual(status, { available: true, reason: "unverified" })
    assert.equal(monitor.snapshot().permission, "unknown")
})

test("requestPermission releases the microphone and exposes labels", async () => {
    const { monitor, mediaDevices } = createMonitor([output("default", "", "")])
    mediaDevices.getUserMediaImpl = async () => {
        mediaDevices.devices = chromeList()
        return { getTracks: () => [{ stop: () => { mediaDevices.stoppedTracks++ } }] }
    }

    const result = await monitor.requestPermission()
    assert.deepEqual(result, { ok: true })
    assert.equal(mediaDevices.stoppedTracks, 1)
    assert.equal(monitor.snapshot().permission, "granted")
})

test("denied permission is reported, not thrown, and the snapshot reflects it", async () => {
    const { monitor, mediaDevices } = createMonitor([output("default", "", "")])
    mediaDevices.getUserMediaImpl = async () => {
        const error = new Error("denied")
        error.name = "NotAllowedError"
        throw error
    }
    await monitor.refresh()

    const result = await monitor.requestPermission()
    assert.deepEqual(result, { ok: false, error: "NotAllowedError" })
    assert.equal(monitor.snapshot().permission, "denied")
})

test("unsupported platform: ensureReady still resolves using only the probe", async () => {
    const monitor = createAudioOutputMonitor({ timing: FAST_TIMING, getEnv: () => ({ secureContext: false }) })
    monitor.setTarget(HEADSET)

    assert.equal(monitor.snapshot().supported, false)
    assert.equal(monitor.snapshot().permission, "unsupported")
    const outcome = await monitor.ensureReady({ probe: async () => AUDIO_PROBE.OK, timeoutMs: 200 })
    assert.equal(outcome.status, "ready")
})

test("refresh never hangs when enumerateDevices does not settle", async () => {
    const { monitor, mediaDevices } = createMonitor()
    mediaDevices.enumerateImpl = () => new Promise(() => { })
    const startedAt = Date.now()
    await monitor.refresh()
    assert.ok(Date.now() - startedAt < 500)
})

test("ensureReady resolves immediately when there is no target and the probe is ok", async () => {
    const { monitor } = createMonitor()
    let probes = 0
    const outcome = await monitor.ensureReady({ probe: async () => { probes++; return AUDIO_PROBE.OK }, timeoutMs: 500 })
    assert.equal(outcome.status, "ready")
    assert.equal(probes, 1)
})

test("an inconclusive probe never blocks", async () => {
    const { monitor } = createMonitor()
    const outcome = await monitor.ensureReady({ probe: async () => AUDIO_PROBE.INCONCLUSIVE, timeoutMs: 500 })
    assert.equal(outcome.status, "ready")
})

test("a throwing probe fails open", async () => {
    const { monitor } = createMonitor()
    const outcome = await monitor.ensureReady({ probe: async () => { throw new Error("boom") }, timeoutMs: 500 })
    assert.equal(outcome.status, "ready")
})

test("device-error probes keep waiting and succeed on a later attempt, announcing the reason once", async () => {
    const { monitor } = createMonitor()
    const attempts = []
    const announced = []
    const outcome = await monitor.ensureReady({
        timeoutMs: 2000,
        onWaiting: reason => announced.push(reason),
        probe: async attempt => {
            attempts.push(attempt)
            return attempt < 3 ? AUDIO_PROBE.DEVICE_ERROR : AUDIO_PROBE.OK
        }
    })
    assert.equal(outcome.status, "ready")
    assert.deepEqual(attempts, [0, 1, 2, 3])
    assert.deepEqual(announced, ["device-error"])
})

test("waits for the target and starts as soon as a devicechange makes it the default", async () => {
    const { monitor, mediaDevices } = createMonitor(chromeList({ defaultOf: "speakers" }), { backoffMs: [5000] })
    monitor.setTarget(HEADSET)
    monitor.start()

    const announced = []
    let probed = 0
    const pending = monitor.ensureReady({
        timeoutMs: 4000,
        onWaiting: reason => announced.push(reason),
        probe: async () => { probed++; return AUDIO_PROBE.OK }
    })

    await waitFor(() => announced.length > 0, { message: "waiting announcement" })
    assert.deepEqual(announced, ["not-default"])
    assert.equal(probed, 0, "must not probe while the target is not the default")

    const connectedAt = Date.now()
    mediaDevices.setDevices(chromeList({ defaultOf: "headset" }))
    const outcome = await pending

    assert.equal(outcome.status, "ready")
    assert.ok(Date.now() - connectedAt < 1000, "resolved by the event, not by the 5 s backoff")
    assert.equal(probed, 1)
    monitor.stop()
})

test("times out without ever probing when the target never appears", async () => {
    const { monitor } = createMonitor(chromeList().filter(d => d.deviceId !== "bt-1"))
    monitor.setTarget(HEADSET)
    let probed = 0

    const outcome = await monitor.ensureReady({ timeoutMs: 120, probe: async () => { probed++; return AUDIO_PROBE.OK } })
    assert.deepEqual(outcome, { status: "timeout", reason: "missing" })
    assert.equal(probed, 0)
})

test("abort signal ends the wait promptly", async () => {
    const { monitor } = createMonitor(chromeList().filter(d => d.deviceId !== "bt-1"))
    monitor.setTarget(HEADSET)
    const controller = new AbortController()

    const pending = monitor.ensureReady({ timeoutMs: 0, signal: controller.signal, probe: async () => AUDIO_PROBE.OK })
    await delay(30)
    controller.abort()
    const outcome = await pending
    assert.equal(outcome.status, "aborted")
})

test("an already aborted signal returns immediately", async () => {
    const { monitor } = createMonitor()
    const controller = new AbortController()
    controller.abort()
    const outcome = await monitor.ensureReady({ signal: controller.signal, probe: async () => AUDIO_PROBE.OK })
    assert.equal(outcome.status, "aborted")
})

test("devicechange events are debounced into a single refresh and a single notification", async () => {
    const { monitor, mediaDevices } = createMonitor(chromeList(), { debounceMs: 30 })
    monitor.start()
    await waitFor(() => monitor.snapshot().outputs.length > 0, { message: "initial enumeration" })

    let enumerations = 0
    const original = mediaDevices.enumerateImpl
    mediaDevices.enumerateImpl = async () => { enumerations++; return original() }
    let notifications = 0
    monitor.onChange(() => notifications++)

    mediaDevices.devices = chromeList({ defaultOf: "headset" })
    for (let i = 0; i < 5; i++) mediaDevices.dispatchEvent(new Event("devicechange"))
    await delay(120)

    assert.equal(enumerations, 1)
    assert.equal(notifications, 1)
    monitor.stop()
})

test("stop removes listeners", async () => {
    const { monitor, mediaDevices } = createMonitor()
    monitor.start()
    await waitFor(() => monitor.snapshot().outputs.length > 0)
    monitor.stop()

    let enumerations = 0
    mediaDevices.enumerateImpl = async () => { enumerations++; return [] }
    mediaDevices.dispatchEvent(new Event("devicechange"))
    await delay(60)
    assert.equal(enumerations, 0)
})
