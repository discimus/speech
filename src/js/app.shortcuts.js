const SHORTCUT_ACTION = Object.freeze({
    CLOSE_QUEUE_PANEL: "close-queue-panel",
    TRAP_QUEUE_FOCUS: "trap-queue-focus",
    CLOSE_VOICE_LIST: "close-voice-list",
    CLOSE_LANGUAGE_LIST: "close-language-list",
    CLOSE_SETTINGS: "close-settings",
    CLOSE_SHORTCUTS: "close-shortcuts",
    SPEAK_NOW: "speak-now",
    TOGGLE_PAUSE: "toggle-pause",
    ADD_TO_QUEUE: "add-to-queue",
    TOGGLE_SHORTCUTS: "toggle-shortcuts",
    STOP: "stop",
    TOGGLE_FOCUS_SPEAK: "toggle-focus-speak"
})

const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"])
const INTERACTIVE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT", "BUTTON", "A", "SUMMARY"])

function tagNameOf(target) {
    return target && target.tagName ? String(target.tagName).toUpperCase() : ""
}

function isEditableTarget(target) {
    if (!target) return false
    if (target.isContentEditable === true) return true
    return EDITABLE_TAGS.has(tagNameOf(target))
}

function isInteractiveTarget(target) {
    if (!target) return false
    if (target.isContentEditable === true) return true
    return INTERACTIVE_TAGS.has(tagNameOf(target))
}

/**
 * Resolves a keydown event into a single app action. Keeping modifier and focus
 * filtering here makes keyboard behavior predictable and unit-testable.
 */
function resolveShortcut(event, state = {}) {
    if (!event) return null

    const key = event.key
    const ctrlOrMeta = Boolean(event.ctrlKey || event.metaKey)
    const editable = isEditableTarget(event.target)
    const interactive = isInteractiveTarget(event.target)
    const queueSheetOpen = Boolean(state.queueSheetOpen)
    const settingsOpen = Boolean(state.settingsOpen)
    const overlayOpen = Boolean(state.showShortcuts || state.voiceListOpen || state.languageListOpen)
    const panelOpen = queueSheetOpen || settingsOpen
    const canToggleTransport = Boolean(state.isPlaying) || (Number(state.queueRemainingCount) || 0) > 0
    const canSubmit = Boolean(state.hasText || state.canPaste)

    if (queueSheetOpen) {
        if (key === "Escape") return { action: SHORTCUT_ACTION.CLOSE_QUEUE_PANEL, preventDefault: true }
        if (key === "Tab") return { action: SHORTCUT_ACTION.TRAP_QUEUE_FOCUS, preventDefault: false }
    }

    if (key === "Escape") {
        if (state.voiceListOpen) return { action: SHORTCUT_ACTION.CLOSE_VOICE_LIST, preventDefault: false }
        if (state.languageListOpen) return { action: SHORTCUT_ACTION.CLOSE_LANGUAGE_LIST, preventDefault: false }
        if (settingsOpen) return { action: SHORTCUT_ACTION.CLOSE_SETTINGS, preventDefault: false }
        if (state.showShortcuts) return { action: SHORTCUT_ACTION.CLOSE_SHORTCUTS, preventDefault: false }
        if (event.shiftKey && !ctrlOrMeta && !event.altKey && !event.repeat &&
            !overlayOpen && !panelOpen && canToggleTransport) {
            return { action: SHORTCUT_ACTION.STOP, preventDefault: true }
        }
        return null
    }

    if (key === "Enter" && ctrlOrMeta && !event.altKey && !overlayOpen) {
        if (event.shiftKey) {
            if (!canSubmit) return null
            return { action: SHORTCUT_ACTION.ADD_TO_QUEUE, preventDefault: true }
        }
        if (state.isPlaying) return { action: SHORTCUT_ACTION.TOGGLE_PAUSE, preventDefault: true }
        if (canSubmit) return { action: SHORTCUT_ACTION.SPEAK_NOW, preventDefault: true }
        return null
    }

    if ((key === " " || event.code === "Space") && !event.repeat &&
        !ctrlOrMeta && !event.altKey && !event.shiftKey &&
        !interactive && !overlayOpen && !panelOpen && canToggleTransport) {
        return { action: SHORTCUT_ACTION.TOGGLE_PAUSE, preventDefault: true }
    }

    if (key === "?" && !event.repeat && !ctrlOrMeta && !event.altKey &&
        !interactive && !state.voiceListOpen && !state.languageListOpen &&
        !settingsOpen && !queueSheetOpen) {
        return { action: SHORTCUT_ACTION.TOGGLE_SHORTCUTS, preventDefault: true }
    }

    if (key === "F2" && !event.repeat &&
        !ctrlOrMeta && !event.altKey && !event.shiftKey && !editable) {
        return { action: SHORTCUT_ACTION.TOGGLE_FOCUS_SPEAK, preventDefault: true }
    }

    return null
}

export { SHORTCUT_ACTION, isEditableTarget, isInteractiveTarget, resolveShortcut }
