const test = require("node:test")
const assert = require("node:assert/strict")
const { splitSpeechChunks } = require("../../src/js/app.speech-chunker.js")

test("returns no chunks for empty or blank text", () => {
    assert.deepEqual(splitSpeechChunks(""), [])
    assert.deepEqual(splitSpeechChunks("   "), [])
    assert.deepEqual(splitSpeechChunks(null), [])
})

test("keeps short text as a single chunk", () => {
    assert.deepEqual(splitSpeechChunks("Hello world. How are you?"), ["Hello world. How are you?"])
})

test("splits at sentence boundaries and packs sentences up to the limit", () => {
    const a = "a".repeat(60) + "."
    const b = "b".repeat(60) + "."
    const c = "c".repeat(60) + "."
    const chunks = splitSpeechChunks(`${a} ${b} ${c}`, 130)
    assert.deepEqual(chunks, [`${a} ${b}`, c])
})

test("does not split decimals or abbreviations without a following space", () => {
    assert.deepEqual(splitSpeechChunks("Pi is 3.14 and e is 2.71."), ["Pi is 3.14 and e is 2.71."])
})

test("breaks an oversized sentence at punctuation, then spaces, never exceeding the limit", () => {
    const text = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ") + "."
    const chunks = splitSpeechChunks(text, 50)
    assert.ok(chunks.length > 1)
    for (const chunk of chunks) assert.ok(chunk.length <= 50, `chunk too long: ${chunk.length}`)
    assert.equal(chunks.join(" "), text)
})

test("hard-cuts text without any boundary and does not split surrogate pairs", () => {
    const chunks = splitSpeechChunks("\u{1F600}".repeat(40), 11)
    for (const chunk of chunks) {
        assert.ok(chunk.length <= 11)
        assert.equal([...chunk].join(""), chunk)
        assert.ok(!/[\uD800-\uDBFF]$/.test(chunk), "chunk ends with a lone high surrogate")
    }
    assert.equal(chunks.join(""), "\u{1F600}".repeat(40))
})

test("never loses or reorders text", () => {
    const text = "Primeira frase. Segunda frase! Terceira frase? " + "x".repeat(450) + " fim."
    const chunks = splitSpeechChunks(text, 120)
    const normalize = s => s.replace(/\s+/g, "")
    assert.equal(normalize(chunks.join(" ")), normalize(text))
})
