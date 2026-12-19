import test from "node:test"
import assert from "node:assert/strict"
import { createHarness, delay, waitFor } from "../helpers/fakes.js"

async function waitQueueFinished(h, count) {
    await waitFor(
        () => h.synth.completed.length === count && h.app.queueItems.every(item => item.status === "done"),
        { message: `queue to finish ${count} item(s)` }
    )
}

test("split mode queues each text segment in order", async t => {
    const h = createHarness()
    t.after(h.dispose)
    h.services.app = h.app
    h.app.queueMode = true
    h.app.splitSegments = true
    h.app.speechContent = "Os sistemas distribuídos permitem\nque componentes trabalhem.\n\nSegunda parte."

    const result = h.services.speakCurrentContent()
    assert.equal(result.ok, true)
    assert.equal(result.batch, true)
    assert.equal(result.added, 2)
    assert.equal(result.started, true)
    assert.deepEqual(
        Array.from(h.app.queueItems, item => item.text),
        ["Os sistemas distribuídos permitem que componentes trabalhem.", "Segunda parte."]
    )

    await waitQueueFinished(h, 2)
    assert.deepEqual(h.synth.completed, [
        "Os sistemas distribuídos permitem que componentes trabalhem.",
        "Segunda parte."
    ])
})

test("split mode in immediate mode replaces the queue and plays all segments sequentially", async t => {
    const h = createHarness()
    t.after(h.dispose)
    h.services.app = h.app
    h.app.queueMode = false
    h.app.splitSegments = true

    h.queue.enqueue("Item antigo.")
    await waitFor(() => h.engine.playbackState === "speaking")
    h.app.speechContent = "Primeiro segmento.\n\nSegundo segmento."
    const result = h.services.speakCurrentContent()
    assert.equal(result.ok, true)
    assert.equal(result.batch, true)
    assert.equal(result.added, 2)
    assert.equal(result.started, true)
    assert.deepEqual(
        Array.from(h.app.queueItems, item => item.text),
        ["Primeiro segmento.", "Segundo segmento."]
    )

    await waitQueueFinished(h, 2)
    assert.deepEqual(h.synth.completed, ["Primeiro segmento.", "Segundo segmento."])
})

test("split mode in focus clipboard enqueues segments and skips partial duplicates", async t => {
    const clipboard = { text: "", readText() { return Promise.resolve(this.text) } }
    const h = createHarness({ clipboard })
    t.after(h.dispose)
    h.services.app = h.app
    h.app.splitSegments = true

    h.queue.enqueue("Segundo.")
    await waitFor(() => h.engine.playbackState === "speaking")

    clipboard.text = "Primeiro.\n\nSegundo."
    const result = await h.services.speakFromClipboard()
    assert.equal(result.ok, true)
    assert.equal(result.batch, true)
    assert.equal(result.added, 1)
    assert.equal(result.duplicates, 1)
    assert.equal(result.started, false)
    assert.equal(h.app.speechContent, "Primeiro.\n\nSegundo.")
    assert.deepEqual(
        Array.from(h.app.queueItems, item => item.text),
        ["Segundo.", "Primeiro."]
    )

    await waitQueueFinished(h, 2)
    assert.deepEqual(h.synth.completed, ["Segundo.", "Primeiro."])
})

test("split mode focus clipboard reports when every segment is a duplicate without overwriting text", async t => {
    const clipboard = { text: "", readText() { return Promise.resolve(this.text) } }
    const h = createHarness({ clipboard })
    t.after(h.dispose)
    h.services.app = h.app
    h.app.splitSegments = true
    h.app.speechContent = "Texto digitado."

    h.queue.enqueue("Repetido.")
    await waitFor(() => h.engine.playbackState === "speaking")

    clipboard.text = "Repetido.\n\nREPETIDO."
    const result = await h.services.speakFromClipboard()
    assert.equal(result.ok, false)
    assert.equal(result.reason, "duplicate")
    assert.equal(result.batch, true)
    assert.equal(result.duplicates, 2)
    assert.equal(h.app.speechContent, "Texto digitado.")
    assert.equal(h.queue.items.length, 1)
})

test("split mode focus clipboard applies the same segmentation to clipboard reads", async t => {
    const clipboard = {
        text: "Linha visual um\ncontinuação.\n\nOutro parágrafo.",
        readText() { return Promise.resolve(this.text) }
    }
    const h = createHarness({ clipboard })
    t.after(h.dispose)
    h.services.app = h.app
    h.app.splitSegments = true

    const result = await h.services.speakFromClipboard()
    assert.equal(result.ok, true)
    assert.equal(result.added, 2)
    assert.deepEqual(
        Array.from(h.app.queueItems, item => item.text),
        ["Linha visual um continuação.", "Outro parágrafo."]
    )
    await waitQueueFinished(h, 2)
    assert.deepEqual(h.synth.completed, ["Linha visual um continuação.", "Outro parágrafo."])
})

test("split toggle is persisted and auto-disables after idle without clearing the queue", async t => {
    const h = createHarness()
    t.after(() => {
        clearTimeout(h.app._noticeTimer)
        h.dispose()
    })
    Object.assign(h.app, h.appConfig.methods)
    h.services.app = h.app
    h.app.splitSegments = true
    h.queue.enqueue("Texto na fila.")
    await waitQueueFinished(h, 1)
    h.storage.set("speech_focus_speak_last_activity", String(Date.now() - 6 * 60 * 1000))

    h.app._checkFocusSpeakIdle()

    assert.equal(h.app.splitSegments, false)
    assert.equal(h.storage.get("speech_split_segments"), "false")
    assert.match(h.app.idleNoticeText, /divisão em trechos/i)
    assert.equal(h.app.queueItems.length, 1)
})

test("manual split toggle persists state and preserves queue", t => {
    const h = createHarness()
    t.after(h.dispose)
    Object.assign(h.app, h.appConfig.methods)
    h.services.app = h.app
    h.queue.enqueue("Texto na fila.")
    h.app.toggleSplitSegments()

    assert.equal(h.app.splitSegments, true)
    assert.equal(h.storage.get("speech_split_segments"), "true")
    assert.equal(h.app.queueItems.length, 1)

    h.app.toggleSplitSegments()
    assert.equal(h.app.splitSegments, false)
    assert.equal(h.storage.get("speech_split_segments"), "false")
    assert.equal(h.app.queueItems.length, 1)
})

test("split and focus-speak disable together after idle with a combined notice", async t => {
    const h = createHarness()
    t.after(() => {
        clearTimeout(h.app._noticeTimer)
        h.dispose()
    })
    Object.assign(h.app, h.appConfig.methods)
    h.services.app = h.app
    h.app.focusSpeak = true
    h.app.splitSegments = true
    h.queue.enqueue("Conteúdo.")
    await waitQueueFinished(h, 1)
    h.storage.set("speech_focus_speak_last_activity", String(Date.now() - 6 * 60 * 1000))

    h.app._checkFocusSpeakIdle()

    assert.equal(h.app.focusSpeak, false)
    assert.equal(h.app.splitSegments, false)
    assert.equal(h.app.queueItems.length, 0)
    assert.match(h.app.idleNoticeText, /Ler ao focar e a divisão em trechos/i)
})

test("speaking activity prevents split mode from auto-disabling", async t => {
    const h = createHarness()
    t.after(() => {
        clearTimeout(h.app._noticeTimer)
        h.dispose()
    })
    Object.assign(h.app, h.appConfig.methods)
    h.services.app = h.app
    h.app.splitSegments = true
    h.synth.behavior = entry => (entry.probe ? "ok" : "hang")
    h.queue.enqueue("Fala longa.")
    await waitFor(() => h.engine.playbackState === "speaking")
    h.storage.set("speech_focus_speak_last_activity", String(Date.now() - 6 * 60 * 1000))

    h.app._checkFocusSpeakIdle()
    await delay(20)

    assert.equal(h.app.splitSegments, true)
    assert.ok(Number(h.storage.get("speech_focus_speak_last_activity")) > Date.now() - 10000)
    h.services.abort()
})

test("split toggle starts disabled by default and restores persisted state", t => {
    const h = createHarness()
    t.after(() => h.dispose())
    const defaults = h.appConfig.data()
    assert.equal(defaults.splitSegments, false)

    h.storage.set("speech_split_segments", "true")
    const restored = h.appConfig.data()
    assert.equal(restored.splitSegments, true)
})
