import { PLAYBACK } from "./app.constants.js"
import { normalizeSpeechContent } from "./app.text.js"

const CONTENT_QUEUE_STATUS = Object.freeze({
    PENDING: "pending",
    SPEAKING: "speaking",
    DONE: "done",
    ERROR: "error"
})

// Same spoken content must produce the same fingerprint even when formatting differs.
// Punctuation and accents are preserved because they change how the text is spoken.
function createContentFingerprint(text) {
    return normalizeSpeechContent(text || "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase()
}

const contentQueue = {
    app: null,
    engine: null,
    items: [],
    activeId: null,
    lastFailedId: null,
    paused: false,
    nextId: 1,
    unsubscribeFinish: null,

    useApp(app, engine) {
        if (this.unsubscribeFinish) {
            this.unsubscribeFinish()
            this.unsubscribeFinish = null
        }
        this.app = app
        this.engine = engine
        if (this.engine) {
            this.unsubscribeFinish = this.engine.onFinish(result => this.handleEngineFinish(result))
        }
        this.items = []
        this.activeId = null
        this.lastFailedId = null
        this.paused = false
        this.nextId = 1
        this.publish()
        return this
    },

    dispose() {
        this.reset()
        if (this.unsubscribeFinish) {
            this.unsubscribeFinish()
            this.unsubscribeFinish = null
        }
        this.app = null
        this.engine = null
    },

    publish() {
        if (!this.app) return
        // Publish plain snapshots; Vue reactivity must not depend on objects mutated here.
        this.app.queueItems = this.items.map(item => ({ ...item }))
        this.app.queuePaused = this.paused
    },

    canStartNow() {
        return !this.paused &&
            !this.activeId &&
            this.engine &&
            this.engine.playbackState === PLAYBACK.IDLE &&
            !this.engine.isActive()
    },

    hasPending() {
        return this.items.some(item => item.status === CONTENT_QUEUE_STATUS.PENDING)
    },

    hasUnfinishedWork() {
        return this.activeId !== null || this.items.some(item =>
            item.status !== CONTENT_QUEUE_STATUS.DONE
        )
    },

    pauseQueue() {
        const engineBusy = this.engine &&
            (this.engine.isActive() || this.engine.isPaused() || this.engine.playbackState === PLAYBACK.BLOCKED)
        if (this.paused || (!this.hasPending() && this.activeId === null && !engineBusy)) return false
        this.paused = true
        this.publish()
        if (this.engine && typeof this.engine.pause === "function") this.engine.pause()
        return true
    },

    resumeQueue() {
        if (!this.paused) return false
        this.paused = false
        this.publish()
        if (this.engine && typeof this.engine.isPaused === "function" && this.engine.isPaused()) {
            this.engine.resume()
            return true
        }
        if (this.canStartNow() && this.hasPending()) this.startNext()
        return true
    },

    keepPauseWithActiveWork() {
        return this.engine && typeof this.engine.isPaused === "function" && this.engine.isPaused()
    },

    enqueue(rawText) {
        const text = normalizeSpeechContent(rawText || "").trim()
        if (text.length === 0) return { ok: false, reason: "empty" }

        const fingerprint = createContentFingerprint(text)
        // Failed items stay queued until the user retries or removes them, so they also
        // count as duplicates. Completed items do not: the same text may be read again.
        const duplicate = this.items.find(item =>
            item.status !== CONTENT_QUEUE_STATUS.DONE && item.fingerprint === fingerprint
        )
        if (duplicate) {
            return {
                ok: false,
                reason: "duplicate",
                status: duplicate.status,
                item: { ...duplicate }
            }
        }

        const item = {
            id: this.nextId++,
            text,
            fingerprint,
            status: CONTENT_QUEUE_STATUS.PENDING,
            error: null
        }
        this.items.push(item)

        let started = false
        if (this.canStartNow()) {
            started = this.startNext()
        } else {
            this.publish()
        }

        return { ok: true, item: { ...item }, started }
    },

    rewindItem(id) {
        const targetIndex = this.items.findIndex(item => item.id === id)
        if (targetIndex < 0) return { ok: false, reason: "not-found" }
        const target = this.items[targetIndex]
        if (target.status !== CONTENT_QUEUE_STATUS.DONE) {
            return { ok: false, reason: "not-done" }
        }

        const hadActive = this.activeId !== null
        // Rewinding to a later item supersedes any pending replay requests before it.
        for (let i = 0; i < targetIndex; i++) {
            const item = this.items[i]
            if (item.status === CONTENT_QUEUE_STATUS.PENDING ||
                item.status === CONTENT_QUEUE_STATUS.SPEAKING) {
                item.status = CONTENT_QUEUE_STATUS.DONE
                item.error = null
            }
        }
        // The chosen item and every item after it replay in their original order.
        for (let i = targetIndex; i < this.items.length; i++) {
            const item = this.items[i]
            item.status = CONTENT_QUEUE_STATUS.PENDING
            item.error = null
        }
        this.activeId = null
        if (this.lastFailedId !== null) {
            this.lastFailedId = null
            if (this.engine && typeof this.engine.discardFailedSpeech === "function") {
                this.engine.discardFailedSpeech()
            }
        }

        if (this.engine && (hadActive || this.engine.isActive())) {
            this.engine.abort()
        }

        let started = false
        if (this.canStartNow()) {
            started = this.startNext()
        } else {
            this.publish()
        }
        return { ok: true, item: { ...target }, started, targetIndex }
    },

    startNext({ cueBeforeStart = false } = {}) {
        if (this.activeId || this.paused) return false

        const next = this.items.find(item => item.status === CONTENT_QUEUE_STATUS.PENDING)
        if (!next) {
            this.publish()
            return false
        }

        this.activeId = next.id
        this.lastFailedId = null
        next.status = CONTENT_QUEUE_STATUS.SPEAKING
        next.error = null
        this.publish()

        let request
        try {
            request = this.engine.speakText(next.text, { cueBeforeStart })
        } catch (error) {
            console.log(error)
            this.failActive(next.id, "exception")
            return true
        }

        if (request && typeof request.catch === "function") {
            request.catch(error => {
                console.log(error)
                this.failActive(next.id, "exception")
            })
        }
        return true
    },

    failActive(id, reason) {
        if (this.activeId !== id) return
        const item = this.items.find(entry => entry.id === id)
        if (item) {
            item.status = CONTENT_QUEUE_STATUS.ERROR
            item.error = reason || "failed"
        }
        this.activeId = null
        this.publish()
    },

    handleEngineFinish(result) {
        const outcome = result && result.status ? result : { status: "completed" }
        const active = this.activeId !== null
            ? this.items.find(item => item.id === this.activeId)
            : null

        if (!active) {
            // A request that did not come from the queue finished (for example, a manual
            // speech started while the queue was idle). If a queue item is waiting, continue.
            this.activeId = null
            if (outcome.status === "completed" && this.hasPending()) this.startNext()
            return
        }

        if (outcome.status === "completed") {
            active.status = CONTENT_QUEUE_STATUS.DONE
            active.error = null
        } else if (outcome.status === "cancelled") {
            active.status = CONTENT_QUEUE_STATUS.ERROR
            active.error = outcome.reason || "cancelled"
        } else {
            active.status = CONTENT_QUEUE_STATUS.ERROR
            active.error = outcome.reason || "failed"
            this.lastFailedId = active.id
        }
        this.activeId = null

        if (outcome.status === "completed") {
            // Only a normal completion followed by another item is a paragraph
            // transition. Starts, rewinds and retries never cue.
            if (this.startNext({ cueBeforeStart: outcome.cueNextItem === true })) return
        }
        if (this.paused && !this.hasPending() && !this.keepPauseWithActiveWork() && this.activeId === null) {
            this.paused = false
        }
        this.publish()
    },

    removeItem(id) {
        const index = this.items.findIndex(item => item.id === id)
        if (index < 0) return false
        const [removed] = this.items.splice(index, 1)
        if (removed.status === CONTENT_QUEUE_STATUS.SPEAKING) {
            this.items.splice(index, 0, removed)
            return false
        }
        if (this.lastFailedId === removed.id) {
            this.lastFailedId = null
            if (this.engine && typeof this.engine.discardFailedSpeech === "function") {
                this.engine.discardFailedSpeech()
            }
        }
        if (this.paused && !this.hasPending() && !this.keepPauseWithActiveWork() && this.activeId === null) {
            this.paused = false
        }
        this.publish()
        if (this.canStartNow() && this.hasPending()) this.startNext()
        return true
    },

    retryItem(id) {
        const item = this.items.find(entry => entry.id === id)
        if (!item || item.status !== CONTENT_QUEUE_STATUS.ERROR) return false
        if (this.lastFailedId === id) {
            this.lastFailedId = null
            if (this.engine && typeof this.engine.discardFailedSpeech === "function") {
                this.engine.discardFailedSpeech()
            }
        }
        item.status = CONTENT_QUEUE_STATUS.PENDING
        item.error = null
        this.publish()
        if (this.canStartNow()) this.startNext()
        return true
    },

    clearQueued() {
        const before = this.items.length
        this.items = this.items.filter(item =>
            item.status === CONTENT_QUEUE_STATUS.SPEAKING ||
            item.status === CONTENT_QUEUE_STATUS.DONE
        )
        if (this.lastFailedId !== null && !this.items.some(item => item.id === this.lastFailedId)) {
            this.lastFailedId = null
            if (this.engine && typeof this.engine.discardFailedSpeech === "function") {
                this.engine.discardFailedSpeech()
            }
        }
        const hadPause = this.paused
        if (this.paused && !this.hasPending() && !this.keepPauseWithActiveWork() && this.activeId === null) {
            this.paused = false
        }
        if (this.items.length !== before || this.paused !== hadPause) this.publish()
    },

    reset() {
        const changed = this.items.length > 0 || this.activeId !== null || this.paused
        this.items = []
        this.activeId = null
        this.lastFailedId = null
        this.paused = false
        if (changed) this.publish()
    }
}

export { CONTENT_QUEUE_STATUS, createContentFingerprint, contentQueue }
