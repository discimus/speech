const AUDIO_PROBE = Object.freeze({
    OK: "ok",
    DEVICE_ERROR: "device-error",
    INCONCLUSIVE: "inconclusive"
})

const AUDIO_WAIT_REASON = Object.freeze({
    MISSING: "missing",
    NOT_DEFAULT: "not-default",
    DEVICE_ERROR: "device-error"
})

const AUDIO_OUTPUT_TIMING = Object.freeze({
    debounceMs: 250,
    settleMs: 500,
    enumerateTimeoutMs: 2000,
    backoffMs: [250, 500, 1000, 2000]
})

const AUDIO_VIRTUAL_OUTPUT_IDS = ["default", "communications"]

function isVirtualOutput(output) {
    return AUDIO_VIRTUAL_OUTPUT_IDS.includes(output.deviceId)
}

function stripDefaultLabelPrefix(label) {
    return String(label || "").replace(/^(default|padr[aã]o|predefinid[oa])\s*-\s*/i, "")
}

function normalizeOutputs(devices) {
    return (devices || [])
        .filter(d => d && d.kind === "audiooutput")
        .map(d => ({
            deviceId: String(d.deviceId || ""),
            label: String(d.label || ""),
            groupId: String(d.groupId || "")
        }))
}

// Chromium exposes a virtual "default" entry that shares groupId (and, with a
// "Default - " prefix, the label) with the physical device behind it. Firefox/Safari
// list the system default first. Both are inferences; the web has no direct API.
function resolveSystemDefault(outputs) {
    const virtual = outputs.find(o => o.deviceId === "default")
    if (virtual) {
        return { groupId: virtual.groupId, label: stripDefaultLabelPrefix(virtual.label) }
    }
    const first = outputs[0]
    return first ? { groupId: first.groupId, label: first.label } : null
}

function isDefaultOutput(output, systemDefault) {
    if (!systemDefault) return false
    if (output.deviceId === "default") return true
    if (systemDefault.groupId && output.groupId === systemDefault.groupId) return true
    return systemDefault.label !== "" && output.label === systemDefault.label
}

function findTargetOutput(outputs, target) {
    if (!target) return null
    const physical = outputs.filter(o => !isVirtualOutput(o))
    if (target.deviceId) {
        const byId = physical.find(o => o.deviceId === target.deviceId)
        if (byId) return byId
    }
    if (target.label) {
        const byLabel = physical.filter(o => o.label === target.label)
        if (byLabel.length > 0) {
            return byLabel.find(o => !target.groupId || o.groupId === target.groupId) || byLabel[0]
        }
    }
    return null
}

function normalizeTarget(target) {
    if (!target || (!target.deviceId && !target.label)) return null
    return {
        deviceId: String(target.deviceId || ""),
        label: String(target.label || ""),
        groupId: String(target.groupId || "")
    }
}

function withTimeout(promise, ms) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("timeout")), ms)
        promise.then(
            value => { clearTimeout(timer); resolve(value) },
            error => { clearTimeout(timer); reject(error) }
        )
    })
}

function defaultAudioEnv() {
    return {
        mediaDevices: typeof navigator !== "undefined" ? navigator.mediaDevices : undefined,
        windowRef: typeof window !== "undefined" ? window : undefined,
        documentRef: typeof document !== "undefined" ? document : undefined,
        secureContext: typeof window !== "undefined" ? window.isSecureContext === true : false
    }
}

/**
 * Tracks which audio outputs exist and whether the configured target is the system
 * default, and lets callers wait until the output is ready.
 *
 * Platform limits (see README): the voice of speechSynthesis cannot be routed to a
 * device, so "target is ready" means "target is the system default output" plus a
 * caller-supplied readiness probe. Without microphone permission the browser hides
 * device labels, so the target cannot be verified and only the probe applies.
 */
function createAudioOutputMonitor(options = {}) {
    const timing = { ...AUDIO_OUTPUT_TIMING, ...(options.timing || {}) }
    const getEnv = options.getEnv || defaultAudioEnv
    const state = {
        started: false,
        outputs: [],
        labelsVisible: false,
        permissionDenied: false,
        target: null,
        changeSeq: 0
    }
    const listeners = new Set()
    const waiters = new Set()
    let refreshPromise = null
    let debounceTimer = null
    let detach = null
    let lastSignature = ""

    function evaluateTarget() {
        if (!state.target) return { available: true, reason: "no-target" }
        if (!getEnv().mediaDevices || !state.labelsVisible) return { available: true, reason: "unverified" }

        const match = findTargetOutput(state.outputs, state.target)
        if (!match) return { available: false, reason: AUDIO_WAIT_REASON.MISSING }
        if (!isDefaultOutput(match, resolveSystemDefault(state.outputs))) {
            return { available: false, reason: AUDIO_WAIT_REASON.NOT_DEFAULT }
        }
        return { available: true, reason: "ok" }
    }

    function permissionState(supported) {
        if (!supported) return "unsupported"
        if (state.labelsVisible) return "granted"
        return state.permissionDenied ? "denied" : "unknown"
    }

    function snapshot() {
        const env = getEnv()
        const mediaDevices = env.mediaDevices
        const supported = !!mediaDevices && typeof mediaDevices.enumerateDevices === "function"
        const systemDefault = resolveSystemDefault(state.outputs)
        const match = findTargetOutput(state.outputs, state.target)

        return {
            supported,
            secureContext: !!env.secureContext,
            deviceChangeSupported: supported && typeof mediaDevices.addEventListener === "function",
            permission: permissionState(supported),
            outputs: state.outputs
                .filter(o => !isVirtualOutput(o))
                .map(o => ({ ...o, isDefault: isDefaultOutput(o, systemDefault) })),
            target: state.target ? { ...state.target } : null,
            targetMatchId: match ? match.deviceId : null,
            targetStatus: evaluateTarget()
        }
    }

    function notifyIfChanged() {
        const signature = JSON.stringify([state.outputs, state.labelsVisible, state.permissionDenied, state.target, state.changeSeq])
        if (signature === lastSignature) return
        lastSignature = signature

        for (const listener of [...listeners]) {
            try { listener(snapshot()) } catch (e) { console.log(e) }
        }
        for (const wake of [...waiters]) wake()
    }

    function nudge() {
        for (const wake of [...waiters]) wake()
    }

    function refresh() {
        if (refreshPromise) return refreshPromise

        const mediaDevices = getEnv().mediaDevices
        if (!mediaDevices || typeof mediaDevices.enumerateDevices !== "function") {
            return Promise.resolve(snapshot())
        }

        // Some browsers only settle enumerateDevices() while the document has focus,
        // so never let a waiter hang on it.
        refreshPromise = withTimeout(Promise.resolve().then(() => mediaDevices.enumerateDevices()), timing.enumerateTimeoutMs)
            .then(devices => {
                state.outputs = normalizeOutputs(devices)
                state.labelsVisible = state.outputs.some(o => o.label !== "")
                if (state.labelsVisible) state.permissionDenied = false
            })
            .catch(() => { })
            .then(() => {
                refreshPromise = null
                notifyIfChanged()
                return snapshot()
            })

        return refreshPromise
    }

    async function requestPermission() {
        const mediaDevices = getEnv().mediaDevices
        if (!mediaDevices || typeof mediaDevices.getUserMedia !== "function") {
            return { ok: false, error: "unsupported" }
        }

        let stream = null
        try {
            stream = await mediaDevices.getUserMedia({ audio: true })
            state.permissionDenied = false
        } catch (e) {
            const name = (e && e.name) || "error"
            if (name === "NotAllowedError" || name === "SecurityError") state.permissionDenied = true
            notifyIfChanged()
            return { ok: false, error: name }
        } finally {
            // The microphone is only needed to unlock device labels; release it at once.
            if (stream) stream.getTracks().forEach(track => track.stop())
        }

        await refresh()
        return { ok: true }
    }

    function setTarget(target) {
        state.target = normalizeTarget(target)
        notifyIfChanged()
    }

    async function checkTarget() {
        if (state.target) await refresh()
        return evaluateTarget()
    }

    function onChange(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
    }

    function start() {
        if (state.started) return
        state.started = true

        const { mediaDevices, windowRef, documentRef } = getEnv()

        const onDeviceChange = () => {
            clearTimeout(debounceTimer)
            debounceTimer = setTimeout(() => {
                debounceTimer = null
                // Count the event itself: a device can change state (e.g. A2DP <-> HFP)
                // without altering the enumerated list, and listeners must still react.
                state.changeSeq++
                refresh()
            }, timing.debounceMs)
        }
        const onFocus = () => nudge()
        const onVisibility = () => {
            if (documentRef && documentRef.visibilityState === "visible") nudge()
        }

        if (mediaDevices && typeof mediaDevices.addEventListener === "function") {
            mediaDevices.addEventListener("devicechange", onDeviceChange)
        }
        if (windowRef && typeof windowRef.addEventListener === "function") {
            windowRef.addEventListener("focus", onFocus)
        }
        if (documentRef && typeof documentRef.addEventListener === "function") {
            documentRef.addEventListener("visibilitychange", onVisibility)
        }

        detach = () => {
            if (mediaDevices && typeof mediaDevices.removeEventListener === "function") {
                mediaDevices.removeEventListener("devicechange", onDeviceChange)
            }
            if (windowRef && typeof windowRef.removeEventListener === "function") {
                windowRef.removeEventListener("focus", onFocus)
            }
            if (documentRef && typeof documentRef.removeEventListener === "function") {
                documentRef.removeEventListener("visibilitychange", onVisibility)
            }
        }

        refresh()
    }

    function stop() {
        if (!state.started) return
        state.started = false
        clearTimeout(debounceTimer)
        debounceTimer = null
        if (detach) detach()
        detach = null
    }

    function waitForSignal(delayMs, signal) {
        return new Promise(resolve => {
            let timer = null
            const finish = outcome => {
                clearTimeout(timer)
                waiters.delete(onWake)
                if (signal) signal.removeEventListener("abort", onAbort)
                resolve(outcome)
            }
            const onWake = () => finish("change")
            const onAbort = () => finish("abort")

            if (signal && signal.aborted) return finish("abort")
            if (signal) signal.addEventListener("abort", onAbort, { once: true })
            waiters.add(onWake)
            timer = setTimeout(() => finish("timer"), delayMs)
        })
    }

    function abortableSleep(ms, signal) {
        return new Promise(resolve => {
            let timer = null
            const onAbort = () => { clearTimeout(timer); resolve() }
            if (signal && signal.aborted) return resolve()
            if (signal) signal.addEventListener("abort", onAbort, { once: true })
            timer = setTimeout(() => {
                if (signal) signal.removeEventListener("abort", onAbort)
                resolve()
            }, ms)
        })
    }

    async function runProbe(probe, attempt) {
        if (typeof probe !== "function") return AUDIO_PROBE.OK
        try {
            return await probe(attempt)
        } catch (e) {
            console.log(e)
            return AUDIO_PROBE.INCONCLUSIVE
        }
    }

    /**
     * Resolves { status: "ready" | "timeout" | "aborted", reason } once the target is
     * the default output and `probe(attempt)` does not report AUDIO_PROBE.DEVICE_ERROR.
     * Reevaluates on device changes, focus/visibility, and a capped backoff timer that
     * only runs while waiting. timeoutMs <= 0 waits indefinitely.
     */
    async function ensureReady({ probe, timeoutMs = 0, signal, onWaiting } = {}) {
        const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : Infinity
        let attempt = 0
        let announced = null

        while (true) {
            if (signal && signal.aborted) return { status: "aborted", reason: announced }

            const check = await checkTarget()
            let reason = check.available ? null : check.reason

            if (reason === null) {
                const result = await runProbe(probe, attempt)
                if (signal && signal.aborted) return { status: "aborted", reason: announced }
                if (result === AUDIO_PROBE.DEVICE_ERROR) reason = AUDIO_WAIT_REASON.DEVICE_ERROR
            }

            if (reason === null) return { status: "ready", reason: check.reason }

            if (reason !== announced) {
                announced = reason
                if (typeof onWaiting === "function") onWaiting(reason)
            }

            const remaining = deadline - Date.now()
            if (remaining <= 0) return { status: "timeout", reason }

            const backoff = timing.backoffMs[Math.min(attempt, timing.backoffMs.length - 1)]
            attempt++

            const outcome = await waitForSignal(Math.min(backoff, remaining), signal)
            if (outcome === "abort") return { status: "aborted", reason }
            if (outcome === "change") await abortableSleep(timing.settleMs, signal)
        }
    }

    return {
        start,
        stop,
        refresh,
        snapshot,
        onChange,
        setTarget,
        getTarget: () => (state.target ? { ...state.target } : null),
        checkTarget,
        requestPermission,
        ensureReady
    }
}

if (typeof module !== "undefined" && module.exports) {
    module.exports = {
        AUDIO_PROBE,
        AUDIO_WAIT_REASON,
        createAudioOutputMonitor,
        normalizeOutputs,
        resolveSystemDefault,
        isDefaultOutput,
        findTargetOutput
    }
}
