const VOICE_SETTINGS_KEY = 'speech_voice_settings'
const LEGACY_SPEED_KEY = 'speech_speed'
const SAVED_VOICE_KEY = 'speech_voice'

const DEFAULT_SPEED = 1
const MIN_SPEED = 0.5
const MAX_SPEED = 2

function normalizeSpeed(value) {
    if (value === null || value === undefined || value === '') return DEFAULT_SPEED
    const speed = Number(value)
    if (!Number.isFinite(speed)) return DEFAULT_SPEED
    const clamped = Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed))
    return Math.round(clamped * 10) / 10
}

function parseVoiceSettings(raw) {
    if (raw === null || raw === undefined || raw === '') return {}
    try {
        const parsed = JSON.parse(raw)
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch {
        return {}
    }
}

function readVoiceSettings() {
    try {
        return parseVoiceSettings(localStorage.getItem(VOICE_SETTINGS_KEY))
    } catch {
        return {}
    }
}

function writeVoiceSettings(settings) {
    try {
        localStorage.setItem(VOICE_SETTINGS_KEY, JSON.stringify(settings))
    } catch {
        // Storage may be unavailable; settings still apply for the current session.
    }
}

function getVoiceSpeed(settings, voiceName) {
    if (!voiceName || !settings || typeof settings !== 'object' || Array.isArray(settings)) {
        return DEFAULT_SPEED
    }
    const entry = settings[voiceName]
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return DEFAULT_SPEED
    return normalizeSpeed(entry.speed)
}

// Immutable update that preserves any other persisted settings of the same voice.
function setVoiceSpeed(settings, voiceName, speed) {
    const base = settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {}
    if (!voiceName) return base
    const current = base[voiceName]
    const entry = current && typeof current === 'object' && !Array.isArray(current) ? current : {}
    return {
        ...base,
        [voiceName]: {
            ...entry,
            speed: normalizeSpeed(speed)
        }
    }
}

// Moves the old global speed to the saved/current voice once, so other voices start at 1.
function migrateLegacySpeed(settings, fallbackVoiceName = null) {
    let legacyRaw
    let savedVoice
    try {
        legacyRaw = localStorage.getItem(LEGACY_SPEED_KEY)
        savedVoice = localStorage.getItem(SAVED_VOICE_KEY)
    } catch {
        return settings
    }
    if (legacyRaw === null) return settings

    const voiceName = savedVoice || fallbackVoiceName
    if (!voiceName) return settings

    const current = settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {}
    const entry = current[voiceName]
    const hasStoredSpeed = Boolean(entry) &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        entry.speed !== undefined &&
        entry.speed !== null

    let next = current
    if (!hasStoredSpeed) {
        next = setVoiceSpeed(current, voiceName, legacyRaw)
        writeVoiceSettings(next)
    }
    try {
        localStorage.removeItem(LEGACY_SPEED_KEY)
    } catch {
        // Ignore storage failures; the legacy key will be retried next load.
    }
    return next
}

export {
    DEFAULT_SPEED,
    MAX_SPEED,
    MIN_SPEED,
    SAVED_VOICE_KEY,
    LEGACY_SPEED_KEY,
    VOICE_SETTINGS_KEY,
    getVoiceSpeed,
    migrateLegacySpeed,
    normalizeSpeed,
    parseVoiceSettings,
    readVoiceSettings,
    setVoiceSpeed,
    writeVoiceSettings
}
