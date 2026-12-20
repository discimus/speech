import test from "node:test"
import assert from "node:assert/strict"
import { loadApp } from "../helpers/fakes.js"

test("speech content starts empty and ignores legacy persisted drafts", t => {
    const loaded = loadApp()
    t.after(() => loaded.services.dispose())
    loaded.storage.set("speech_draft", "Conteúdo antigo em cache.")

    const data = loaded.appConfig.data()

    assert.equal(data.speechContent, "")
})

test("queue pause action reflects idle, speaking and paused states", t => {
    const loaded = loadApp()
    t.after(() => loaded.services.dispose())
    const computed = loaded.appConfig.computed

    assert.equal(computed.queuePauseAction.call({
        queueRemainingCount: 0,
        queuePendingCount: 0,
        queuePaused: false,
        queueItems: []
    }), null)

    const onlyCurrent = computed.queuePauseAction.call({
        queueRemainingCount: 1,
        queuePendingCount: 0,
        queuePaused: false,
        queueItems: [{ status: "speaking" }]
    })
    assert.equal(onlyCurrent.label, "Pausar")
    assert.equal(onlyCurrent.disabled, false)

    const paused = computed.queuePauseAction.call({
        queueRemainingCount: 1,
        queuePendingCount: 0,
        queuePaused: true,
        queueItems: [{ status: "speaking" }]
    })
    assert.equal(paused.label, "Retomar")
    assert.equal(paused.disabled, false)
    assert.equal(paused.accent, true)

    const manualPlaying = computed.queuePauseAction.call({
        isPlaying: true,
        queueRemainingCount: 0,
        queuePendingCount: 0,
        queuePaused: false,
        queueItems: []
    })
    assert.equal(manualPlaying.label, "Pausar")

    const manualPaused = computed.queuePauseAction.call({
        isPlaying: true,
        queueRemainingCount: 0,
        queuePendingCount: 0,
        queuePaused: true,
        queueItems: []
    })
    assert.equal(manualPaused.label, "Retomar")
    assert.equal(manualPaused.accent, true)
})

test("retrying state is exposed as a warning status while playback stays active", t => {
    const loaded = loadApp()
    t.after(() => loaded.services.dispose())
    const computed = loaded.appConfig.computed

    const status = computed.playbackStatus.call({
        statusMessage: "",
        queuePaused: false,
        queuePendingCount: 0,
        playbackState: "retrying"
    })
    assert.equal(status.text, "Tentando novamente…")
    assert.equal(status.tone, "warning")

    assert.equal(computed.isPlaying.call({
        statusMessage: "",
        playbackState: "retrying",
        queueItems: [],
        queuePaused: false,
        queuePendingCount: 0
    }), true)
    assert.equal(
        loaded.appConfig.methods.queueItemStatusLabel.call({ playbackState: "retrying" }, { status: "speaking" }),
        "Tentando novamente…"
    )
})

test("replay control is only available while the current speech is active", t => {
    const loaded = loadApp()
    t.after(() => loaded.services.dispose())
    const computed = loaded.appConfig.computed

    assert.equal(computed.canReplayCurrent.call({ statusMessage: "On" }), true)
    assert.equal(computed.canReplayCurrent.call({ statusMessage: "" }), false)
})

test("activeQueueItemId tracks the queue item currently speaking", t => {
    const loaded = loadApp()
    t.after(() => loaded.services.dispose())
    const computed = loaded.appConfig.computed

    assert.equal(computed.activeQueueItemId.call({
        queueItems: [{ id: 1, status: "done" }, { id: 2, status: "pending" }]
    }), null)
    assert.equal(computed.activeQueueItemId.call({
        queueItems: [{ id: 1, status: "done" }, { id: 2, status: "speaking" }]
    }), 2)
})

test("submit and transport computed state reflects content and playback", t => {
    const loaded = loadApp()
    t.after(() => loaded.services.dispose())
    const computed = loaded.appConfig.computed

    assert.equal(computed.canSubmit.call({ hasText: false, canPaste: false }), false)
    assert.equal(computed.canSubmit.call({ hasText: false, canPaste: true }), true)

    assert.equal(computed.transportVisible.call({ isPlaying: false, queueRemainingCount: 0 }), false)
    assert.equal(computed.transportVisible.call({ isPlaying: false, queueRemainingCount: 1 }), true)
    assert.equal(computed.transportVisible.call({ isPlaying: true, queueRemainingCount: 0 }), true)

    assert.equal(computed.stopAction.call({ queueRemainingCount: 0 }).label, "Parar")
    assert.equal(computed.stopAction.call({ queueRemainingCount: 1 }).label, "Parar")
    assert.equal(computed.stopAction.call({ queueRemainingCount: 2 }).label, "Parar tudo")
})

test("a paused queue still counts as active playback and shows its status", t => {
    const loaded = loadApp()
    t.after(() => loaded.services.dispose())
    const computed = loaded.appConfig.computed

    const pausedContext = {
        statusMessage: "",
        playbackState: "idle",
        queuePaused: true,
        queuePendingCount: 1,
        progressLabel: "",
        queueItems: [{ status: "pending" }]
    }
    assert.equal(computed.isPlaying.call(pausedContext), true)
    assert.equal(computed.playbackStatus.call(pausedContext).text, "Fila pausada")

    const audioPausedContext = {
        statusMessage: "",
        playbackState: "paused",
        queuePaused: true,
        queuePendingCount: 0,
        progressLabel: "trecho 2 de 3",
        queueItems: [{ status: "speaking" }]
    }
    assert.equal(computed.playbackStatus.call(audioPausedContext).text, "Leitura pausada")
    assert.equal(computed.isPlaying.call(audioPausedContext), true)
    assert.equal(loaded.appConfig.methods.queueItemStatusLabel.call({
        playbackState: "paused",
        progressLabel: "trecho 2 de 3",
        queuePaused: true
    }, { status: "speaking" }), "Pausado · trecho 2 de 3")
})

test("keyboard shortcut resolver is wired to app actions", t => {
    const loaded = loadApp()
    t.after(() => loaded.services.dispose())
    const calls = []
    const context = {
        queueSheetOpen: false,
        showShortcuts: false,
        voiceListOpen: false,
        languageListOpen: false,
        settingsOpen: false,
        isPlaying: true,
        hasText: true,
        canPaste: true,
        queueRemainingCount: 1,
        toggleQueuePause: () => calls.push("pause"),
        enqueueText: () => calls.push("enqueue"),
        speakNow: () => calls.push("speak"),
        stop: () => calls.push("stop"),
        toggleShortcutsModal: () => calls.push("shortcuts"),
        toggleFocusSpeak: () => calls.push("focus"),
        closeQueuePanel: () => calls.push("close-queue"),
        _trapQueuePanelFocus: () => calls.push("trap-focus")
    }
    const dispatch = payload => {
        let prevented = false
        loaded.appConfig.methods._onKeyDown.call(context, {
            target: { tagName: "BODY" },
            ctrlKey: false,
            metaKey: false,
            altKey: false,
            shiftKey: false,
            repeat: false,
            preventDefault() { prevented = true },
            ...payload
        })
        return prevented
    }

    assert.equal(dispatch({ key: " " }), true)
    assert.equal(dispatch({ key: "Enter", ctrlKey: true, shiftKey: true }), true)
    assert.equal(dispatch({ key: "Escape", shiftKey: true }), true)
    assert.equal(dispatch({ key: "?" }), true)
    assert.equal(dispatch({ key: "F2" }), true)
    assert.equal(dispatch({ key: "Tab", target: { tagName: "TEXTAREA" } }), false)
    assert.deepEqual(calls, ["pause", "enqueue", "stop", "shortcuts", "focus"])
})

test("speech content is not persisted when it changes", t => {
    const loaded = loadApp()
    t.after(() => loaded.services.dispose())
    const data = loaded.appConfig.data()

    assert.equal(loaded.appConfig.watch.speechContent, undefined)
    assert.equal(loaded.storage.has("speech_draft"), false)

    // Simulate the watcher dispatch: no watcher may write the content to storage.
    for (const [key, handler] of Object.entries(loaded.appConfig.watch || {})) {
        if (key === "voice" || key === "voiceListOpen") continue
        if (typeof handler === "function") handler.call({ ...data, speechContent: "Novo conteúdo." }, "Novo conteúdo.")
    }
    assert.equal(loaded.storage.has("speech_draft"), false)
})
