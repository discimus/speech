import path from "node:path"
import vm from "node:vm"
import { fileURLToPath } from "node:url"
import { buildSync } from "esbuild"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, "..", "..")
const JS_DIR = path.join(ROOT, "src", "js")

let cachedBundleCode = null

// Tests execute the real browser modules inside a vm context with browser globals.
// esbuild bundles the ESM source graph once per process, keeping module isolation intact.
function getBrowserBundleCode() {
    if (cachedBundleCode) return cachedBundleCode

    const entry = [
        `export { AUDIO_PROBE, createAudioOutputMonitor } from ${JSON.stringify(path.join(JS_DIR, "app.audio-output.js"))}`,
        `export { splitSpeechChunks } from ${JSON.stringify(path.join(JS_DIR, "app.speech-chunker.js"))}`,
        `export { speechEngine, services, outputMonitor } from ${JSON.stringify(path.join(JS_DIR, "app.services.js"))}`,
        `export { contentQueue, createContentFingerprint, CONTENT_QUEUE_STATUS } from ${JSON.stringify(path.join(JS_DIR, "app.content-queue.js"))}`,
        `export { appConfig } from ${JSON.stringify(path.join(JS_DIR, "app.config.js"))}`,
        `export { DEFAULT_SPEED, VOICE_SETTINGS_KEY, LEGACY_SPEED_KEY, getVoiceSpeed, migrateLegacySpeed, normalizeSpeed, parseVoiceSettings, setVoiceSpeed } from ${JSON.stringify(path.join(JS_DIR, "app.voice-settings.js"))}`
    ].join("\n")

    const result = buildSync({
        stdin: { contents: entry, resolveDir: ROOT, loader: "js" },
        bundle: true,
        format: "iife",
        globalName: "SpeechApp",
        write: false,
        logLevel: "silent"
    })
    cachedBundleCode = result.outputFiles[0].text
    return cachedBundleCode
}

const FAST_TIMING = Object.freeze({ debounceMs: 5, settleMs: 5, enumerateTimeoutMs: 80, backoffMs: [10, 20] })

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(predicate, { timeout = 3000, message = "condition" } = {}) {
    const startedAt = Date.now()
    while (Date.now() - startedAt < timeout) {
        if (predicate()) return
        await delay(5)
    }
    throw new Error(`Timed out waiting for ${message}`)
}

class FakeUtterance {
    constructor(text) {
        this.text = text
        this.volume = 1
        this.rate = 1
        this.voice = null
        this.lang = ""
    }
}

/**
 * Scriptable speechSynthesis. `behavior(entry)` picks what happens to each utterance:
 * "ok" (start + end), "audio-hardware" (error, never starts), "hang" (starts, never ends)
 * or "silent" (never starts, no error).
 */
class FakeSpeechSynthesis {
    constructor() {
        this.speaking = false
        this.pending = false
        this.paused = false
        this.log = []
        this.completed = []
        this.cancelCount = 0
        this.behavior = () => "ok"
        this.current = null
    }

    speak(utterance) {
        const probe = utterance.volume === 0
        const entry = { text: utterance.text, probe, outcome: null, rate: utterance.rate, voice: utterance.voice }
        this.log.push(entry)

        const behavior = this.behavior(entry)
        const timers = []
        const run = (ms, fn) => timers.push(setTimeout(fn, ms))
        const finish = () => {
            if (this.current === handle) {
                this.current = null
                this.speaking = false
            }
        }
        const handle = { utterance, entry, timers, finish }
        this.current = handle
        this.speaking = true

        if (behavior === "audio-hardware") {
            run(2, () => {
                entry.outcome = "audio-hardware"
                finish()
                if (utterance.onerror) utterance.onerror({ error: "audio-hardware" })
            })
        } else if (behavior === "silent") {
            entry.outcome = "silent"
        } else if (behavior !== "ok" && behavior !== "hang") {
            run(2, () => {
                entry.outcome = behavior
                finish()
                if (utterance.onerror) utterance.onerror({ error: behavior })
            })
        } else {
            run(2, () => { if (utterance.onstart) utterance.onstart({}) })
            if (behavior === "hang") {
                entry.outcome = "hang"
            } else {
                run(6, () => {
                    entry.outcome = "ok"
                    if (!probe) this.completed.push(utterance.text)
                    finish()
                    if (utterance.onend) utterance.onend({})
                })
            }
        }
    }

    cancel() {
        this.cancelCount++
        const handle = this.current
        if (!handle) return
        handle.timers.forEach(clearTimeout)
        handle.entry.outcome = handle.entry.outcome || "canceled"
        handle.finish()
        setTimeout(() => {
            if (handle.utterance.onerror) handle.utterance.onerror({ error: "canceled" })
        }, 0)
    }

    get spoken() {
        return this.log.filter(entry => !entry.probe).map(entry => entry.text)
    }

    get probes() {
        return this.log.filter(entry => entry.probe)
    }
}

class FakeMediaDevices extends EventTarget {
    constructor(devices = []) {
        super()
        this.devices = devices
        this.getUserMediaImpl = async () => ({ getTracks: () => [{ stop: () => { this.stoppedTracks++ } }] })
        this.stoppedTracks = 0
        this.enumerateImpl = async () => this.devices.slice()
    }

    enumerateDevices() {
        return this.enumerateImpl()
    }

    getUserMedia(constraints) {
        return this.getUserMediaImpl(constraints)
    }

    setDevices(devices, { emit = true } = {}) {
        this.devices = devices
        if (emit) this.dispatchEvent(new Event("devicechange"))
    }
}

function createFakeCueAudioContextClass({ state = "running", endDelayMs = 4, onStart } = {}) {
    const instances = []
    const starts = []

    class FakeCueAudioContext {
        constructor() {
            this.state = state
            this.sampleRate = 48000
            this.destination = {}
            this.sources = []
            this.bufferCount = 0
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
                connect() { },
                disconnect() { },
                start() {
                    source.started = true
                    starts.push(source)
                    if (onStart) onStart(source)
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
            if (this.state !== "closed") this.state = "running"
            return Promise.resolve()
        }
        close() {
            this.closed = true
            this.state = "closed"
            return Promise.resolve()
        }
    }

    FakeCueAudioContext.instances = instances
    FakeCueAudioContext.starts = starts
    return FakeCueAudioContext
}

function output(deviceId, label, groupId) {
    return { kind: "audiooutput", deviceId, label, groupId }
}

// Chromium-style list: a virtual "default" entry sharing groupId with the physical default.
function chromeList({ defaultOf = "speakers", extra = [] } = {}) {
    const physical = {
        speakers: output("spk-1", "Speakers", "g-spk"),
        headset: output("bt-1", "Headset BT", "g-bt")
    }
    const all = [physical[defaultOf], ...extra, ...Object.values(physical).filter(p => p !== physical[defaultOf])]
    const def = physical[defaultOf]
    return [output("default", `Default - ${def.label}`, def.groupId), ...all]
}

function makeEnv(mediaDevices) {
    const documentRef = new EventTarget()
    documentRef.visibilityState = "visible"
    return { mediaDevices, windowRef: new EventTarget(), documentRef, secureContext: true }
}

function makeApp(overrides = {}) {
    return {
        voice: null,
        speed: 1,
        statusMessage: "",
        playbackState: "idle",
        outputNotice: null,
        outputInfo: null,
        outputTarget: null,
        outputPolicy: "notify",
        outputWaitSeconds: 0.4,
        speechContent: "",
        queueMode: false,
        queueItems: [],
        paragraphCue: true,
        readingEndCue: true,
        notifySpeechActivity() { },
        ...overrides
    }
}

/**
 * Executes the real browser scripts inside a vm context that provides just enough of
 * the DOM surface they touch. Returns the engine, the services facade and the factories.
 */
function loadApp({
    synth = new FakeSpeechSynthesis(),
    mediaDevices = new FakeMediaDevices(chromeList()),
    clipboard = {},
    audioContext = undefined
} = {}) {
    const store = new Map()
    const windowStub = {
        speechSynthesis: synth,
        isSecureContext: true,
        addEventListener() { },
        removeEventListener() { }
    }
    if (audioContext) windowStub.AudioContext = audioContext
    const context = vm.createContext({
        console,
        setTimeout,
        clearTimeout,
        performance,
        AbortController,
        window: windowStub,
        navigator: { mediaDevices, clipboard },
        localStorage: {
            getItem: key => (store.has(key) ? store.get(key) : null),
            setItem: (key, value) => store.set(key, String(value)),
            removeItem: key => store.delete(key)
        },
        SpeechSynthesisUtterance: FakeUtterance
    })

    const api = vm.runInContext(
        `${getBrowserBundleCode()}\n;SpeechApp`,
        context,
        { filename: "browser-bundle.js" }
    )

    return { ...api, synth, mediaDevices, storage: store }
}

/** Engine wired to a fast monitor, a fake app and fresh fakes. */
function createHarness({ appOverrides, mediaDevices, synth, engineTiming, clipboard, audioContext } = {}) {
    const loaded = loadApp({ synth, mediaDevices, clipboard, audioContext })
    const app = makeApp(appOverrides)
    const monitor = loaded.createAudioOutputMonitor({
        timing: FAST_TIMING,
        getEnv: () => makeEnv(loaded.mediaDevices)
    })
    loaded.speechEngine.useApp(app)
    loaded.speechEngine.useMonitor(monitor)
    loaded.contentQueue.useApp(app, loaded.speechEngine)
    Object.assign(loaded.speechEngine.timing, engineTiming || {})
    monitor.setTarget(app.outputTarget)
    monitor.start()

    return {
        ...loaded,
        app,
        monitor,
        engine: loaded.speechEngine,
        queue: loaded.contentQueue,
        dispose: () => {
            loaded.contentQueue.dispose()
            monitor.stop()
            loaded.speechEngine.abort()
        }
    }
}

export {
    FAST_TIMING,
    FakeMediaDevices,
    FakeSpeechSynthesis,
    chromeList,
    createFakeCueAudioContextClass,
    createHarness,
    delay,
    loadApp,
    makeApp,
    makeEnv,
    output,
    waitFor
}
