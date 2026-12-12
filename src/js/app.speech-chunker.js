const SPEECH_CHUNK_MAX_LENGTH = 200

// Matches one sentence at a time: lazily consumes text up to a terminator that is
// followed by whitespace/end ("3.14" is not split), or up to the end of the input.
const SPEECH_SENTENCE_PATTERN = /[\s\S]+?(?:[.!?\u2026]+["')\]\u00BB\u201D]*(?=\s|$)|$)/g

function breakLongSentence(sentence, maxLength) {
    const parts = []
    const minCut = Math.floor(maxLength * 0.4)
    let rest = sentence

    while (rest.length > maxLength) {
        const head = rest.slice(0, maxLength + 1)
        const punctuation = Math.max(head.lastIndexOf(", "), head.lastIndexOf("; "), head.lastIndexOf(": "))
        const space = head.lastIndexOf(" ")

        let end
        if (punctuation >= minCut) {
            end = punctuation + 1
        } else if (space >= minCut) {
            end = space
        } else {
            end = maxLength
            const code = rest.charCodeAt(end - 1)
            if (code >= 0xD800 && code <= 0xDBFF) end -= 1
        }

        parts.push(rest.slice(0, end).trim())
        rest = rest.slice(end).trim()
    }

    if (rest.length > 0) parts.push(rest)
    return parts
}

function splitSpeechChunks(text, maxLength = SPEECH_CHUNK_MAX_LENGTH) {
    const clean = (text || "").trim()
    if (clean.length === 0) return []

    const pieces = []
    for (const raw of clean.match(SPEECH_SENTENCE_PATTERN) || [clean]) {
        const sentence = raw.trim()
        if (sentence.length === 0) continue
        if (sentence.length > maxLength) {
            pieces.push(...breakLongSentence(sentence, maxLength))
        } else {
            pieces.push(sentence)
        }
    }

    const chunks = []
    let current = ""
    for (const piece of pieces) {
        if (current.length === 0) {
            current = piece
        } else if (current.length + 1 + piece.length <= maxLength) {
            current += " " + piece
        } else {
            chunks.push(current)
            current = piece
        }
    }
    if (current.length > 0) chunks.push(current)

    return chunks
}

if (typeof module !== "undefined" && module.exports) {
    module.exports = { splitSpeechChunks, SPEECH_CHUNK_MAX_LENGTH }
}
