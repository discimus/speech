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

const TITLE_CONNECTORS = new Set([
    "de", "da", "do", "das", "dos", "e", "em", "no", "na", "nos", "nas", "para", "por",
    "com", "sem", "sob", "sobre", "entre", "a", "o", "as", "os", "um", "uma", "uns",
    "umas", "the", "of", "and", "or", "in", "on", "at", "to", "for", "with", "from", "by"
])

const SECTION_HEADING_RE = /^(?:introdução|conclusão|considerações finais|referências(?: bibliográficas)?|sumário|resumo|abstract|objetivos?|metodologia|materiais e métodos|resultados|discussão|desenvolvimento|apêndice|anexo)(?:\s*:)?$/iu
const NUMBERED_HEADING_RE = /^\d+(?:\.\d+)*\.?\s+\S/u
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

function analyzeLine(line, context) {
    const trimmed = String(line || "").trim()
    const headingCandidate = trimmed.replace(/[:;]$/u, "")
    const words = headingCandidate.split(/\s+/u).filter(Boolean)
    const letters = headingCandidate.match(/\p{L}/gu) || []
    const terminal = hasSentenceEnd(trimmed)
    const listItem = isListStart(trimmed)
    const numbered = NUMBERED_HEADING_RE.test(headingCandidate)
    const knownSection = SECTION_HEADING_RE.test(headingCandidate)
    const normalizedWords = headingCandidate
        .split(/\s+/u)
        .map(word => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
        .filter(word => word && /\p{L}/u.test(word))
    const significantWords = normalizedWords.filter(word => !TITLE_CONNECTORS.has(word.toLowerCase()))
    const capitalizedSignificant = significantWords.filter(word => /^\p{Lu}/u.test(word))
    const titleCase = significantWords.length > 0 &&
        capitalizedSignificant.length > 0 &&
        capitalizedSignificant.length / significantWords.length >= 0.6
    const letterText = letters.join("")
    const allCaps = letters.length >= 2 &&
        letterText === letterText.toUpperCase() &&
        letterText !== letterText.toLowerCase()
    const shortEnough = words.length > 0 && words.length <= 10
    const nextLine = context.nextLine || ""
    const titleHasContext = context.blankAfter ||
        !context.nextLine ||
        startsWithUppercase(nextLine) ||
        listItem
    const heading = shortEnough &&
        !terminal &&
        !endsWithAbbreviation(trimmed) &&
        (numbered || knownSection || allCaps || (titleCase && titleHasContext))

    return {
        heading,
        listItem,
        terminal,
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
    if (prevInfo.heading) return "split"
    if (nextInfo.heading) return "split"
    if (prevInfo.terminal) return "split"
    if (prevInfo.continuation) return "space"
    if (startsWithLowercase(nextLine)) return "space"
    if (prevInfo.listItem) {
        return startsWithUppercase(nextLine) ? "split" : "space"
    }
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

        const blankBefore = index === 0 || !lines[index - 1].trim()
        const blankAfter = index === lines.length - 1 || !lines[index + 1].trim()
        let nextNonBlank = null
        for (let next = index + 1; next < lines.length; next++) {
            if (lines[next].trim()) {
                nextNonBlank = lines[next].trim()
                break
            }
        }
        const info = analyzeLine(trimmed, {
            blankBefore,
            blankAfter,
            nextLine: nextNonBlank
        })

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
