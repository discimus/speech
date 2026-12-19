const ABBREVIATIONS = new Set([
    "sr", "sra", "srta", "dr", "dra", "prof", "profa", "eng", "enga", "etc", "ex", "exa",
    "p.ex", "pe", "vol", "vols", "cap", "fig", "figs", "pág", "pag", "pags", "nº", "no",
    "art", "arts", "ref", "refs", "ed", "org", "jan", "fev", "mar", "abr", "mai", "jun",
    "jul", "ago", "set", "out", "nov", "dez", "rua", "av", "rod", "km", "kg", "mg", "ml",
    "min", "seg", "tel", "cel", "cep", "cnpj", "cpf", "inc", "al", "vs", "cf", "apud",
    "id", "ibid", "op", "cit", "pp", "p", "e.g", "i.e"
])

const CONTINUATION_WORDS = new Set([
    "e", "ou", "mas", "que", "se", "porque", "pois", "como", "quando", "enquanto",
    "embora", "portanto", "logo", "então", "de", "da", "do", "das", "dos", "em", "no",
    "na", "nos", "nas", "por", "pelo", "pela", "pelos", "pelas", "para", "pra", "com",
    "sem", "sob", "sobre", "entre", "até", "ao", "aos", "à", "às", "um", "uma", "uns",
    "umas", "qual", "quais", "cujo", "cuja", "and", "or", "but", "because", "that", "if",
    "when", "while", "of", "to", "in", "on", "at", "for", "with", "without", "from",
    "by", "as", "the", "an"
])

const LIST_ITEM_RE = /^(?:[-•*–—]\s+|[a-zA-Z]\)\s+|\d+[.)]\s+)\S?/u

function stripLeadingFormatting(line) {
    return String(line || "").replace(/^[\s"'“”‘’«»(\[]+/u, "")
}

function stripTrailingClosing(line) {
    return String(line || "").trim().replace(/["'”’»)\]]+$/u, "")
}

function isUrlOrEmailToken(token) {
    if (/@/u.test(token) || /:\/\//u.test(token) || /^www\./iu.test(token)) return true
    return /^[\w-]+(?:\.[\w-]+)+$/u.test(token) && /\.[a-z]{2,}$/iu.test(token)
}

function endsWithAbbreviation(line) {
    const core = stripTrailingClosing(line)
    if (!core.endsWith(".")) return false
    if (core.endsWith("...")) return false

    const beforeDot = core.slice(0, -1)
    const tokenMatch = beforeDot.match(/(\S+)$/u)
    const rawToken = tokenMatch ? tokenMatch[1] : ""
    const token = rawToken
        .toLowerCase()
        .replace(/^[("'“”‘’«\[]+/u, "")
        .replace(/[)\]]+$/u, "")
    if (ABBREVIATIONS.has(token)) return true
    if (/^\p{Lu}$/u.test(rawToken)) return true
    if (/^(?:\p{L}\.)+\p{L}$/u.test(rawToken)) return true
    return isUrlOrEmailToken(rawToken)
}

function hasSentenceEnd(line) {
    const core = stripTrailingClosing(line)
    if (!core) return false
    if (/[!?…]$/u.test(core)) return true
    if (!core.endsWith(".")) return false
    if (core.endsWith("...")) return true
    if (endsWithAbbreviation(core)) return false
    return true
}

function endsWithHyphenation(line) {
    return /[\p{L}][\-\u2010\u2011]$/u.test(String(line || "").trim())
}

function startsWithLowercase(line) {
    return /^\p{Ll}/u.test(stripLeadingFormatting(line))
}

function startsWithUppercase(line) {
    return /^\p{Lu}/u.test(stripLeadingFormatting(line))
}

function endsWithContinuation(line) {
    const trimmed = String(line || "").trim().replace(/["'”’»)\]]+$/u, "")
    if (!trimmed) return false
    if (/[,;:(\[{/]$/u.test(trimmed)) return true
    if (/[\-–—]$/u.test(trimmed)) return true
    const match = trimmed.match(/(\p{L}+)\.?$/u)
    return Boolean(match && CONTINUATION_WORDS.has(match[1].toLowerCase()))
}

function isListStart(line) {
    const trimmed = String(line || "").trim()
    if (!LIST_ITEM_RE.test(trimmed)) return false
    if (/^\d+[.)]\s+\S/u.test(trimmed)) return true
    return /^(?:[-•*–—]\s+|[a-zA-Z]\)\s+)\S/u.test(trimmed)
}

function analyzeLine(line) {
    const trimmed = String(line || "").trim()
    return {
        listItem: isListStart(trimmed),
        terminal: hasSentenceEnd(trimmed),
        abbreviation: endsWithAbbreviation(trimmed),
        continuation: endsWithContinuation(trimmed),
        hyphenation: endsWithHyphenation(trimmed)
    }
}

function lineStartsNewReference(line) {
    return /^(?:\[\d+\]|\d+\)\s+\p{Lu})/u.test(String(line || "").trim())
}

function decideJoin(prevLine, nextLine, prevInfo, nextInfo) {
    if (prevInfo.hyphenation && startsWithLowercase(nextLine)) return "hyphen"
    if (lineStartsNewReference(nextLine)) return "split"
    if (nextInfo.listItem) return "split"
    if (prevInfo.terminal) return "split"
    if (prevInfo.continuation) return "space"
    if (prevInfo.abbreviation) return "space"
    if (startsWithLowercase(nextLine)) return "space"
    if (startsWithUppercase(nextLine)) return "split"
    return "space"
}

function segmentTextForSpeech(rawText) {
    const text = String(rawText || "").replace(/\r\n?/g, "\n")
    if (!text.trim()) return []

    const lines = text.split("\n")
    const segments = []
    let current = ""
    let prevLine = null
    let prevInfo = null

    const flush = () => {
        const clean = current.trim()
        if (clean) segments.push(clean)
        current = ""
        prevLine = null
        prevInfo = null
    }

    for (let index = 0; index < lines.length; index++) {
        const trimmed = lines[index].trim()
        if (!trimmed) {
            flush()
            continue
        }

        const info = analyzeLine(trimmed)

        if (!current) {
            current = trimmed
        } else {
            const join = decideJoin(prevLine, trimmed, prevInfo, info)
            if (join === "split") {
                flush()
                current = trimmed
            } else if (join === "hyphen") {
                current = current.replace(/[\-\u2010\u2011]\s*$/u, "") + trimmed
            } else {
                current = current.replace(/\s+$/u, "") + " " + trimmed
            }
        }
        prevLine = trimmed
        prevInfo = info
    }

    flush()
    return segments
}

export {
    segmentTextForSpeech
}
