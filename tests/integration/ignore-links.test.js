import test from "node:test"
import assert from "node:assert/strict"
import { createHarness, delay, waitFor } from "../helpers/fakes.js"

async function waitQueueFinished(h, count) {
    await waitFor(
        () => h.synth.completed.length === count && h.app.queueItems.every(item => item.status === "done"),
        { message: `queue to finish ${count} item(s)` }
    )
}

test("links and URLs are ignored by default before queueing speech", async t => {
    const h = createHarness()
    t.after(h.dispose)
    h.services.app = h.app
    h.app.speechContent = "Leia [Documentação](https://exemplo.com) em www.exemplo.com."

    const result = h.services.speakCurrentContent({ enqueue: true })
    assert.equal(result.ok, true)
    assert.equal(h.app.queueItems[0].text, "Leia Documentação em.")
    assert.equal(h.app.speechContent, "Leia [Documentação](https://exemplo.com) em www.exemplo.com.")
    await waitQueueFinished(h, 1)
    assert.deepEqual(h.synth.completed, ["Leia Documentação em."])
})

test("disabling ignoreLinks keeps URLs in the spoken content", async t => {
    const h = createHarness()
    t.after(h.dispose)
    h.services.app = h.app
    h.app.ignoreLinks = false
    h.app.speechContent = "Acesse https://example.com agora."

    h.services.speakCurrentContent({ enqueue: true })
    assert.equal(h.app.queueItems[0].text, "Acesse https://example.com agora.")
    await waitQueueFinished(h, 1)
    assert.deepEqual(h.synth.completed, ["Acesse https://example.com agora."])
})

test("split segmentation runs after link removal", async t => {
    const h = createHarness()
    t.after(h.dispose)
    h.services.app = h.app
    h.app.splitSegments = true
    h.app.speechContent = "Introdução\nAcesse [Site](https://exemplo.com).\n\nOutro parágrafo https://exemplo.org."

    const result = h.services.speakCurrentContent({ enqueue: true })
    assert.equal(result.ok, true)
    assert.equal(result.added, 3)
    assert.deepEqual(
        Array.from(h.app.queueItems, item => item.text),
        ["Introdução", "Acesse Site.", "Outro parágrafo."]
    )
    await waitQueueFinished(h, 3)
})

test("focus clipboard made only of a link does not overwrite typed text or enqueue", async t => {
    const clipboard = { text: "https://example.com/only", readText() { return Promise.resolve(this.text) } }
    const h = createHarness({ clipboard })
    t.after(h.dispose)
    h.services.app = h.app
    h.app.speechContent = "Texto digitado."

    const result = await h.services.speakFromClipboard()
    assert.equal(result.ok, false)
    assert.equal(result.reason, "empty")
    assert.equal(h.app.speechContent, "Texto digitado.")
    assert.equal(h.queue.items.length, 0)
    await delay(30)
    assert.deepEqual(h.synth.completed, [])
})

test("ignoreLinks setting defaults to true and toggles persistent localStorage", t => {
    const h = createHarness()
    t.after(h.dispose)
    Object.assign(h.app, h.appConfig.methods)
    h.services.app = h.app
    const defaults = h.appConfig.data()
    assert.equal(defaults.ignoreLinks, true)

    h.app.ignoreLinks = true
    h.app.toggleIgnoreLinks()
    assert.equal(h.app.ignoreLinks, false)
    assert.equal(h.storage.get("speech_ignore_links"), "false")
    h.app.toggleIgnoreLinks()
    assert.equal(h.app.ignoreLinks, true)
    assert.equal(h.storage.get("speech_ignore_links"), "true")

    h.storage.set("speech_ignore_links", "false")
    assert.equal(h.appConfig.data().ignoreLinks, false)
})

test("ignoreLinks watcher persists changes", t => {
    const loaded = createHarness()
    t.after(() => loaded.dispose())
    loaded.appConfig.watch.ignoreLinks.call({}, false)
    assert.equal(loaded.storage.get("speech_ignore_links"), "false")
})
