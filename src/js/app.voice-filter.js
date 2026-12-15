function normalizeSearchText(text) {
    return String(text || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
}

// Every word typed must appear somewhere in the voice name, language code or language name.
function filterVoices(voices, query, getLanguageName = () => "") {
    const terms = normalizeSearchText(query).split(/\s+/).filter(Boolean)
    if (terms.length === 0) return voices.slice()

    return voices.filter(voice => {
        const haystack = normalizeSearchText([voice.name, voice.lang, getLanguageName(voice.lang)].join(" "))
        return terms.every(term => haystack.includes(term))
    })
}

export { normalizeSearchText, filterVoices }
