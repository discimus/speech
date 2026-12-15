function normalizeSpeechContent(text) {
    return (text || "")
        .replaceAll("\-\n", "")
        .replaceAll(/\-\s+\n/g, "")
        .replaceAll("\-\t", "")
        .replaceAll("\r", " ")
        .replaceAll("\n", " ")
}

export { normalizeSpeechContent }
