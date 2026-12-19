import test from "node:test"
import assert from "node:assert/strict"
import { SHORTCUT_ACTION, resolveShortcut } from "../../src/js/app.shortcuts.js"

function event(key, overrides = {}) {
    return {
        key,
        code: overrides.code || "",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        repeat: false,
        target: { tagName: "BODY" },
        ...overrides
    }
}

test("space toggles pause/retake only for active transport outside interactive elements", () => {
    assert.equal(resolveShortcut(event(" "), {}), null)
    assert.equal(resolveShortcut(event(" "), { isPlaying: true }).action, SHORTCUT_ACTION.TOGGLE_PAUSE)
    assert.equal(resolveShortcut(event(" "), { isPlaying: true }).preventDefault, true)
    assert.equal(resolveShortcut(event(" "), { queueRemainingCount: 1 }).action, SHORTCUT_ACTION.TOGGLE_PAUSE)
    assert.equal(resolveShortcut(event(" ", { code: "Space", key: "Spacebar" }), { isPlaying: true }).action, SHORTCUT_ACTION.TOGGLE_PAUSE)

    assert.equal(resolveShortcut(event(" ", { repeat: true }), { isPlaying: true }), null)
    assert.equal(resolveShortcut(event(" ", { ctrlKey: true }), { isPlaying: true }), null)
    assert.equal(resolveShortcut(event(" ", { shiftKey: true }), { isPlaying: true }), null)
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT", "BUTTON", "A", "SUMMARY"]) {
        assert.equal(resolveShortcut(event(" ", { target: { tagName } }), { isPlaying: true }), null, tagName)
    }
    assert.equal(resolveShortcut(event(" ", { target: { tagName: "DIV", isContentEditable: true } }), { isPlaying: true }), null)
    assert.equal(resolveShortcut(event(" "), { isPlaying: true, showShortcuts: true }), null)
    assert.equal(resolveShortcut(event(" "), { isPlaying: true, settingsOpen: true }), null)
    assert.equal(resolveShortcut(event(" "), { isPlaying: true, queueSheetOpen: true }), null)
})

test("ctrl+enter and ctrl+shift+enter route immediate speech and queueing", () => {
    const speak = resolveShortcut(event("Enter", { ctrlKey: true }), { hasText: true })
    assert.deepEqual(speak, { action: SHORTCUT_ACTION.SPEAK_NOW, preventDefault: true })
    assert.equal(resolveShortcut(event("Enter", { metaKey: true }), { canPaste: true }).action, SHORTCUT_ACTION.SPEAK_NOW)
    assert.equal(resolveShortcut(event("Enter", { ctrlKey: true }), { isPlaying: true }).action, SHORTCUT_ACTION.TOGGLE_PAUSE)
    assert.equal(resolveShortcut(event("Enter", { ctrlKey: true, shiftKey: true }), { hasText: true }).action, SHORTCUT_ACTION.ADD_TO_QUEUE)
    assert.equal(resolveShortcut(event("Enter", { ctrlKey: true, shiftKey: true }), { isPlaying: true, canPaste: true }).action, SHORTCUT_ACTION.ADD_TO_QUEUE)
    assert.equal(resolveShortcut(event("Enter", { ctrlKey: true, shiftKey: true }), {}), null)
    assert.equal(resolveShortcut(event("Enter", { ctrlKey: true, shiftKey: true }), { hasText: true, showShortcuts: true }), null)
    assert.equal(resolveShortcut(event("Enter"), { hasText: true }), null)
})

test("question mark toggles the shortcuts modal outside interactive targets", () => {
    assert.deepEqual(resolveShortcut(event("?"), {}), { action: SHORTCUT_ACTION.TOGGLE_SHORTCUTS, preventDefault: true })
    assert.equal(resolveShortcut(event("?"), { showShortcuts: true }).action, SHORTCUT_ACTION.TOGGLE_SHORTCUTS)
    assert.equal(resolveShortcut(event("?", { target: { tagName: "TEXTAREA" } }), {}), null)
    assert.equal(resolveShortcut(event("?", { target: { tagName: "BUTTON" } }), {}), null)
    assert.equal(resolveShortcut(event("?", { ctrlKey: true }), {}), null)
    assert.equal(resolveShortcut(event("?"), { voiceListOpen: true }), null)
    assert.equal(resolveShortcut(event("?"), { queueSheetOpen: true }), null)
})

test("shift+esc stops only when transport is active and no overlay owns escape", () => {
    assert.deepEqual(resolveShortcut(event("Escape", { shiftKey: true }), { isPlaying: true }), {
        action: SHORTCUT_ACTION.STOP,
        preventDefault: true
    })
    assert.equal(resolveShortcut(event("Escape", { shiftKey: true }), { queueRemainingCount: 1 }).action, SHORTCUT_ACTION.STOP)
    assert.equal(resolveShortcut(event("Escape", { shiftKey: true }), {}), null)
    assert.equal(resolveShortcut(event("Escape", { shiftKey: true }), { isPlaying: true, showShortcuts: true }).action, SHORTCUT_ACTION.CLOSE_SHORTCUTS)
    assert.equal(resolveShortcut(event("Escape", { shiftKey: true }), { isPlaying: true, settingsOpen: true }).action, SHORTCUT_ACTION.CLOSE_SETTINGS)
    assert.equal(resolveShortcut(event("Escape", { ctrlKey: true, shiftKey: true }), { isPlaying: true }), null)
})

test("existing escape panel and f2 shortcuts keep their guards", () => {
    assert.deepEqual(resolveShortcut(event("Escape"), { queueSheetOpen: true }), {
        action: SHORTCUT_ACTION.CLOSE_QUEUE_PANEL,
        preventDefault: true
    })
    assert.deepEqual(resolveShortcut(event("Tab"), { queueSheetOpen: true }), {
        action: SHORTCUT_ACTION.TRAP_QUEUE_FOCUS,
        preventDefault: false
    })
    assert.equal(resolveShortcut(event("Escape"), { voiceListOpen: true }).action, SHORTCUT_ACTION.CLOSE_VOICE_LIST)
    assert.equal(resolveShortcut(event("Escape"), { languageListOpen: true }).action, SHORTCUT_ACTION.CLOSE_LANGUAGE_LIST)
    assert.equal(resolveShortcut(event("F2"), {}).action, SHORTCUT_ACTION.TOGGLE_FOCUS_SPEAK)
    assert.equal(resolveShortcut(event("F2", { target: { tagName: "INPUT" } }), {}), null)
    assert.equal(resolveShortcut(event("F2", { repeat: true }), {}), null)
})
