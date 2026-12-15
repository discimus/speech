import test from "node:test"
import assert from "node:assert/strict"
import { filterVoices, normalizeSearchText } from "../../src/js/app.voice-filter.js"

const voices = [
    { name: "Microsoft Ana Online (Natural) - English (United States)", lang: "en-US" },
    { name: "Microsoft Francisca Online (Natural) - Portuguese (Brazil)", lang: "pt-BR" },
    { name: "Google português do Brasil", lang: "pt-BR" },
    { name: "Microsoft Thalita Mobile - Portuguese (Brazil)", lang: "pt-BR" }
]

const languageNames = { "en-US": "Inglês", "pt-BR": "Português" }
const getLanguageName = lang => languageNames[lang] || ""

test("normalizes case and accents", () => {
    assert.equal(normalizeSearchText("Português"), "portugues")
    assert.equal(normalizeSearchText("  ANA  "), "  ana  ")
})

test("an empty query returns every voice in the original order", () => {
    assert.deepEqual(filterVoices(voices, "   ", getLanguageName), voices)
    assert.notEqual(filterVoices(voices, "", getLanguageName), voices, "returns a copy")
})

test("matches part of the voice name regardless of case and accents", () => {
    const result = filterVoices(voices, "FRANCISCA", getLanguageName)
    assert.deepEqual(result.map(v => v.name), [voices[1].name])
})

test("matches the language code and the language name written in Portuguese", () => {
    assert.equal(filterVoices(voices, "pt-br", getLanguageName).length, 3)
    assert.deepEqual(
        filterVoices(voices, "ingles", getLanguageName).map(v => v.lang),
        ["en-US"]
    )
})

test("every typed word must match, in any order", () => {
    assert.deepEqual(
        filterVoices(voices, "natural ana", getLanguageName).map(v => v.name),
        [voices[0].name]
    )
    assert.equal(filterVoices(voices, "thalita francisca", getLanguageName).length, 0)
})

test("returns an empty list when nothing matches", () => {
    assert.deepEqual(filterVoices(voices, "xyz", getLanguageName), [])
})
