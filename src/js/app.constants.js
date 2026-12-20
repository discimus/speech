const OUTPUT_DEFAULT_WAIT_SECONDS = 8

const PLAYBACK = Object.freeze({
    IDLE: "idle",
    PROBING: "probing",
    WAITING: "waiting",
    SPEAKING: "speaking",
    PAUSED: "paused",
    BLOCKED: "blocked",
    RETRYING: "retrying"
})

const OUTPUT_POLICY = Object.freeze({
    NOTIFY: "notify",
    DEFAULT: "default",
    CANCEL: "cancel"
})

export {
    OUTPUT_DEFAULT_WAIT_SECONDS,
    PLAYBACK,
    OUTPUT_POLICY
}
