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
