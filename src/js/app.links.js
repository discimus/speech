const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu
const MARKDOWN_LINK_RE = /!?\[([^\]]*)\]\(((?:[^()]|\([^()]*\))*)\)/gu
const MARKDOWN_REF_LINK_RE = /!?\[([^\]]+)\]\[[^\]]*\]/gu
const MARKDOWN_REF_DEF_RE = /^[ \t]*\[[^\]]+\]:[ \t]*\S+.*$/gmu
const HTML_ANCHOR_RE = /<a\b[^>]*>([\s\S]*?)<\/a>/giu
const AUTOLINK_RE = /<\s*(?:https?:\/\/|ftp:\/\/|mailto:|www\.)[^>\s]+\s*>/giu
const PROTOCOL_URL_RE = /\b(?:https?|ftp):\/\/[^\s<>"']+/giu
const MAILTO_RE = /\bmailto:[^\s<>"']+/giu
const WWW_URL_RE = /\bwww\.[^\s<>"']+/giu
const BARE_DOMAIN_RE = /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|gov|edu|mil|int|br|pt|es|fr|it|de|nl|io|dev|app|ai|co|info|biz|me|tv|online|site|xyz|tech)(?::\d+)?(?:\/[^\s<>"']*)?/giu
const LINK_TARGET_RE = /^(?:https?:\/\/|ftp:\/\/|mailto:|www\.|\/\/)/iu
const TRAILING_PUNCTUATION_RE = /[.,;:!?)\]]/u

function stripTags(text) {
    return String(text || "").replace(/<[^>]*>/gu, "")
}

function looksLikeLinkTarget(target) {
    const value = String(target || "").trim().replace(/\s+["'][^"']*["']$/u, "")
    return LINK_TARGET_RE.test(value) || /^[^\s@]+\.[^\s@/]+(?:\/\S*)?$/u.test(value)
}

function removeUrlMatch(match) {
    let core = match
    let trailing = ""
    while (core.length > 1 && TRAILING_PUNCTUATION_RE.test(core.slice(-1))) {
        trailing = core.slice(-1) + trailing
        core = core.slice(0, -1)
    }
    return trailing
}

function cleanupText(text) {
    return String(text || "")
        .replace(/[ \t]+/gu, " ")
        .replace(/[ \t]+([.,;:!?…])/gu, "$1")
        .replace(/\(\s*\)|\[\s*\]|\{\s*\}/gu, "")
        .replace(/""|''|“”|‘’/gu, "")
        .replace(/[ \t]+([.,;:!?…])/gu, "$1")
        .replace(/[ \t]{2,}/gu, " ")
        .replace(/[ \t]+(?=\r?\n)/gu, "")
        .replace(/(\r?\n)[ \t]+/gu, "$1")
        .trim()
}

function stripLinksForSpeech(rawText) {
    let text = String(rawText ?? "")
    if (!text) return ""

    const protectedEmails = []
    text = text.replace(EMAIL_RE, email => {
        protectedEmails.push(email)
        return `\uE000${protectedEmails.length - 1}\uE001`
    })

    text = text.replace(HTML_ANCHOR_RE, (_, inner) => stripTags(inner))
    text = text.replace(MARKDOWN_LINK_RE, (match, label, target) => {
        if (!looksLikeLinkTarget(target)) return match
        return label
    })
    text = text.replace(MARKDOWN_REF_DEF_RE, "")
    text = text.replace(MARKDOWN_REF_LINK_RE, (_, label) => label)
    text = text.replace(AUTOLINK_RE, "")
    text = text.replace(PROTOCOL_URL_RE, removeUrlMatch)
    text = text.replace(MAILTO_RE, removeUrlMatch)
    text = text.replace(WWW_URL_RE, removeUrlMatch)
    text = text.replace(BARE_DOMAIN_RE, removeUrlMatch)

    text = cleanupText(text)
    text = text.replace(/\uE000(\d+)\uE001/gu, (_, index) => protectedEmails[Number(index)] || "")
    return text
}

export {
    stripLinksForSpeech
}
