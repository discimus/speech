import test from "node:test"
import assert from "node:assert/strict"
import { loadApp } from "../helpers/fakes.js"

const plain = value => JSON.parse(JSON.stringify(value))

test("normalizeSpeed defaults to 1, clamps the slider range and rounds to 0.1", t => {
    const loaded = loadApp()
    t.after(() => loaded.services.dispose())

    assert.equal(loaded.normalizeSpeed(null), 1)
    assert.equal(loaded.normalizeSpeed(undefined), 1)
    assert.equal(loaded.normalizeSpeed(""), 1)
    assert.equal(loaded.normalizeSpeed("not-a-number"), 1)
    assert.equal(loaded.normalizeSpeed(0.1), 0.5)
    assert.equal(loaded.normalizeSpeed(3), 2)
    assert.equal(loaded.normalizeSpeed("1.24"), 1.2)
    assert.equal(loaded.normalizeSpeed("1.36"), 1.4)
})

test("setVoiceSpeed updates only the given voice and preserves its other settings", t => {
    const loaded = loadApp()
    t.after(() => loaded.services.dispose())

    const initial = { "Voz A": { speed: 1.2, pitch: 0.9 } }
    const next = loaded.setVoiceSpeed(initial, "Voz A", 1.5)
    const withOther = loaded.setVoiceSpeed(next, "Voz B", 0.8)

    assert.equal(initial["Voz A"].speed, 1.2, "input object is not mutated")
    assert.deepEqual(plain(withOther), {
        "Voz A": { speed: 1.5, pitch: 0.9 },
        "Voz B": { speed: 0.8 }
    })
    assert.equal(loaded.getVoiceSpeed(withOther, "Voz A"), 1.5)
    assert.equal(loaded.getVoiceSpeed(withOther, "Voz C"), 1)
    assert.equal(loaded.getVoiceSpeed(null, "Voz A"), 1)
})

test("speed getter/setter is tied to the selected voice and defaults to 1", t => {
    const loaded = loadApp()
    t.after(() => loaded.services.dispose())

    const data = loaded.appConfig.data()
    assert.equal(data.speed, undefined)
    assert.deepEqual(plain(data.voiceSettings), {})

    const speed = loaded.appConfig.computed.speed
    const ctx = { voice: { name: "Voz A" }, voiceSettings: data.voiceSettings }
    assert.equal(speed.get.call(ctx), 1)

    speed.set.call(ctx, "1.4")
    assert.equal(speed.get.call(ctx), 1.4)
    assert.deepEqual(
        JSON.parse(loaded.storage.get("speech_voice_settings")),
        { "Voz A": { speed: 1.4 } }
    )
    assert.equal(loaded.storage.has("speech_speed"), false)

    ctx.voice = { name: "Voz B" }
    assert.equal(speed.get.call(ctx), 1, "another voice starts at 1")
    speed.set.call(ctx, 0.8)
    assert.equal(speed.get.call(ctx), 0.8)

    ctx.voice = { name: "Voz A" }
    assert.equal(speed.get.call(ctx), 1.4, "returning to the first voice restores its speed")
})

test("setting speed keeps other persisted settings for the associated voice", t => {
    const loaded = loadApp()
    t.after(() => loaded.services.dispose())
    loaded.storage.set("speech_voice_settings", JSON.stringify({
        "Voz A": { speed: 1.2, pitch: 0.9 }
    }))

    const data = loaded.appConfig.data()
    const ctx = { voice: { name: "Voz A" }, voiceSettings: data.voiceSettings }
    loaded.appConfig.computed.speed.set.call(ctx, 1.7)

    assert.deepEqual(plain(ctx.voiceSettings["Voz A"]), { speed: 1.7, pitch: 0.9 })
    assert.deepEqual(
        JSON.parse(loaded.storage.get("speech_voice_settings")),
        { "Voz A": { speed: 1.7, pitch: 0.9 } }
    )
})

test("legacy global speed is migrated to the saved voice and removed", t => {
    const loaded = loadApp()
    t.after(() => loaded.services.dispose())
    loaded.storage.set("speech_speed", "1.5")
    loaded.storage.set("speech_voice", "Voz A")

    const data = loaded.appConfig.data()
    const speed = loaded.appConfig.computed.speed

    assert.equal(loaded.storage.has("speech_speed"), false)
    assert.equal(data.voiceSettings["Voz A"].speed, 1.5)
    assert.equal(speed.get.call({ voice: { name: "Voz A" }, voiceSettings: data.voiceSettings }), 1.5)
    assert.equal(speed.get.call({ voice: { name: "Voz B" }, voiceSettings: data.voiceSettings }), 1)
})

test("legacy speed waits for a voice when none was saved, then migrates to it", t => {
    const loaded = loadApp()
    t.after(() => loaded.services.dispose())
    loaded.storage.set("speech_speed", "1.7")

    const data = loaded.appConfig.data()
    assert.equal(loaded.storage.has("speech_speed"), true, "nothing to attach the value to yet")

    const ctx = { voice: { name: "Voz B" }, voiceSettings: data.voiceSettings }
    loaded.appConfig.methods._migrateLegacyVoiceSpeed.call(ctx)

    assert.equal(ctx.voiceSettings["Voz B"].speed, 1.7)
    assert.equal(loaded.storage.has("speech_speed"), false)
})

test("an existing per-voice speed takes precedence over the legacy global value", t => {
    const loaded = loadApp()
    t.after(() => loaded.services.dispose())
    loaded.storage.set("speech_voice_settings", JSON.stringify({ "Voz A": { speed: 0.7 } }))
    loaded.storage.set("speech_speed", "1.9")
    loaded.storage.set("speech_voice", "Voz A")

    const data = loaded.appConfig.data()

    assert.equal(data.voiceSettings["Voz A"].speed, 0.7)
    assert.equal(loaded.storage.has("speech_speed"), false)
})

test("corrupted or invalid persisted settings fall back to safe speeds", t => {
    const loaded = loadApp()
    t.after(() => loaded.services.dispose())

    loaded.storage.set("speech_voice_settings", "{bad json")
    assert.deepEqual(plain(loaded.appConfig.data().voiceSettings), {})

    loaded.storage.set("speech_voice_settings", JSON.stringify({
        A: { speed: 9 },
        B: { speed: "nope" },
        C: { speed: 0 },
        D: { pitch: 0.5 }
    }))
    const data = loaded.appConfig.data()
    assert.equal(loaded.getVoiceSpeed(data.voiceSettings, "A"), 2)
    assert.equal(loaded.getVoiceSpeed(data.voiceSettings, "B"), 1)
    assert.equal(loaded.getVoiceSpeed(data.voiceSettings, "C"), 0.5)
    assert.equal(loaded.getVoiceSpeed(data.voiceSettings, "D"), 1)
})
