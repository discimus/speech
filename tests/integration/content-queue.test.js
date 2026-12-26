import test from "node:test"
import assert from "node:assert/strict"
import {
    FakeSpeechSynthesis,
    createHarness,
    delay,
    waitFor
} from "../helpers/fakes.js"

async function waitQueueFinished(h, count) {
    await waitFor(
        () => h.synth.completed.length === count && h.app.queueItems.every(item => item.status === "done"),
        { message: `queue to finish ${count} item(s)` }
    )
}

test("playback progress reports the current chunk of a long text and clears when playback stops", async t => {
    const sentence = "Palavra ".repeat(16).trim() + "."
    const h = createHarness()
    t.after(h.dispose)
    h.synth.behavior = entry => (entry.probe ? "ok" : "hang")

    h.queue.enqueue(`${sentence} ${sentence} ${sentence}`)
    await waitFor(() => Boolean(h.app.playbackProgress), { message: "playback progress" })
    assert.equal(h.app.playbackProgress.current, 1)
    assert.equal(h.app.playbackProgress.total, 3)

    h.services.abort()
    assert.equal(h.app.playbackProgress, null)
})

test("plays queued contents sequentially, in order, without interrupting the current one", async t => {
    const h = createHarness()
    t.after(h.dispose)

    const first = h.queue.enqueue("Primeiro texto.")
    const second = h.queue.enqueue("Segundo texto.")
    const third = h.queue.enqueue("Terceiro texto.")

    assert.equal(first.ok, true)
    assert.equal(first.started, true)
    assert.equal(second.ok, true)
    assert.equal(second.started, false)
    assert.equal(third.ok, true)
    assert.equal(third.started, false)
    assert.deepEqual(
        Array.from(h.app.queueItems, item => item.status),
        ["speaking", "pending", "pending"]
    )

    await waitQueueFinished(h, 3)
    assert.deepEqual(h.synth.completed, ["Primeiro texto.", "Segundo texto.", "Terceiro texto."])
})

test("ignores duplicates pending or speaking (case/whitespace insensitive) and allows re-adding after completion", async t => {
    const h = createHarness()
    t.after(h.dispose)

    const first = h.queue.enqueue("Olá   mundo.")
    assert.equal(first.ok, true)

    const duplicateSpeaking = h.queue.enqueue("olá mundo.")
    assert.equal(duplicateSpeaking.ok, false)
    assert.equal(duplicateSpeaking.reason, "duplicate")
    assert.equal(duplicateSpeaking.status, "speaking")

    assert.equal(h.queue.enqueue("Segundo texto.").ok, true)
    const duplicatePending = h.queue.enqueue("  SEGUNDO   TEXTO. ")
    assert.equal(duplicatePending.ok, false)
    assert.equal(duplicatePending.reason, "duplicate")
    assert.equal(duplicatePending.status, "pending")
    assert.equal(h.queue.items.length, 2, "duplicates are not added to the queue")

    await waitQueueFinished(h, 2)

    // Completed items leave the dedup window and stay in history for rewinding.
    const again = h.queue.enqueue("OLÁ MUNDO.")
    assert.equal(again.ok, true)
    assert.equal(again.started, true)
    assert.equal(h.queue.items.length, 3)
    await waitFor(() => h.synth.completed.length === 3)
})

test("pausing cancels the current speech and resume replays it before the pending items", async t => {
    const h = createHarness()
    t.after(h.dispose)

    const first = h.queue.enqueue("Primeiro.")
    assert.equal(h.queue.enqueue("Segundo.").ok, true)
    await waitFor(() => h.engine.playbackState === "speaking")

    assert.equal(h.queue.pauseQueue(), true)
    assert.equal(h.queue.pauseQueue(), false)
    assert.equal(h.app.queuePaused, true)
    assert.equal(h.engine.playbackState, "paused")
    assert.equal(h.engine.isActive(), true)
    assert.equal(h.queue.items[0].status, "speaking")

    const addedWhilePaused = h.queue.enqueue("Terceiro.")
    assert.equal(addedWhilePaused.ok, true)
    assert.equal(addedWhilePaused.started, false)
    assert.equal(h.queue.enqueue("Quarto.").started, false)

    await delay(60)
    assert.deepEqual(h.synth.completed, [])
    assert.deepEqual(
        Array.from(h.app.queueItems, item => item.status),
        ["speaking", "pending", "pending", "pending"]
    )

    assert.equal(h.queue.resumeQueue(), true)
    assert.equal(h.queue.resumeQueue(), false)
    assert.equal(h.app.queuePaused, false)
    await waitQueueFinished(h, 4)
    assert.deepEqual(h.synth.completed, ["Primeiro.", "Segundo.", "Terceiro.", "Quarto."])
    assert.equal(h.synth.spoken.filter(text => text === "Primeiro.").length, 2)
    assert.equal(first.started, true)
})

test("queue pause works with a single item and stays paused while audio is held", async t => {
    const h = createHarness()
    t.after(h.dispose)

    h.queue.enqueue("Atual.")
    const pending = h.queue.enqueue("Pendente.")
    await waitFor(() => h.engine.playbackState === "speaking")
    assert.equal(h.queue.pauseQueue(), true)
    assert.equal(h.engine.playbackState, "paused")

    assert.equal(h.queue.removeItem(pending.item.id), true)
    assert.equal(h.app.queuePaused, true, "removing pending items does not unpause held audio")
    assert.equal(h.queue.resumeQueue(), true)
    await waitQueueFinished(h, 1)
    assert.deepEqual(h.synth.completed, ["Atual."])

    h.queue.enqueue("Outro.")
    await waitFor(() => h.engine.playbackState === "speaking")
    h.queue.pauseQueue()
    h.services.abort()
    assert.equal(h.app.queuePaused, false)
    assert.equal(h.engine.playbackState, "idle")
    assert.equal(h.app.queueItems.length, 0)
})

test("pausing during startup holds the queue until resume", async t => {
    const h = createHarness()
    t.after(h.dispose)

    h.queue.enqueue("Texto inicial.")
    assert.equal(h.queue.pauseQueue(), true)
    assert.equal(h.engine.playbackState, "paused")
    await delay(60)
    assert.deepEqual(h.synth.completed, [])

    assert.equal(h.queue.resumeQueue(), true)
    await waitQueueFinished(h, 1)
    assert.deepEqual(h.synth.completed, ["Texto inicial."])
})

test("resume repeats only the interrupted chunk, not previous chunks", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = createHarness({ synth })
    t.after(h.dispose)

    const sentences = [1, 2, 3].map(n => `Frase ${n} ${"conteudo ".repeat(14)}${n}.`)
    const text = sentences.join(" ")
    const chunks = h.splitSpeechChunks(text)
    assert.equal(chunks.length, 3)

    let hangSecond = true
    synth.behavior = entry => {
        if (entry.probe) return "ok"
        if (entry.text === chunks[1] && hangSecond) {
            hangSecond = false
            return "hang"
        }
        return "ok"
    }

    h.queue.enqueue(text)
    await waitFor(
        () => synth.completed.length === 1 && synth.spoken.length === 2 &&
            h.engine.playbackState === "speaking",
        { message: "second chunk speaking" }
    )
    assert.equal(h.engine.queue.index, 1)

    assert.equal(h.queue.pauseQueue(), true)
    assert.equal(h.engine.playbackState, "paused")
    assert.equal(h.engine.queue.index, 1)
    assert.equal(h.app.playbackProgress.current, 2)

    await delay(40)
    assert.deepEqual(synth.completed, [chunks[0]])
    assert.equal(synth.spoken.filter(part => part === chunks[0]).length, 1)

    assert.equal(h.queue.resumeQueue(), true)
    await waitFor(
        () => synth.completed.length === 3 && h.app.queueItems.every(item => item.status === "done"),
        { message: "rewound chunks to finish" }
    )
    assert.deepEqual(synth.completed, Array.from(chunks))
    assert.equal(synth.spoken.filter(part => part === chunks[0]).length, 1)
    assert.equal(synth.spoken.filter(part => part === chunks[1]).length, 2)
    assert.equal(synth.spoken.filter(part => part === chunks[2]).length, 1)
})

test("replaying the current item restarts it from its first chunk without touching the queue", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = createHarness({ synth })
    t.after(h.dispose)

    const sentences = [1, 2, 3].map(n => `Frase ${n} ${"conteudo ".repeat(14)}${n}.`)
    const text = sentences.join(" ")
    const chunks = h.splitSpeechChunks(text)
    assert.equal(chunks.length, 3)

    let hangSecond = true
    synth.behavior = entry => {
        if (entry.probe) return "ok"
        if (entry.text === chunks[1] && hangSecond) {
            hangSecond = false
            return "hang"
        }
        return "ok"
    }

    const item = h.queue.enqueue(text)
    assert.equal(item.started, true)
    assert.equal(h.queue.enqueue("Depois.").started, false)
    await waitFor(
        () => synth.completed.length === 1 && synth.spoken.length === 2 &&
            h.engine.playbackState === "speaking",
        { message: "second chunk speaking" }
    )
    assert.equal(h.engine.queue.index, 1)
    assert.equal(h.queue.items[0].status, "speaking")

    const feedback = []
    const ctx = { showQueueFeedback: (message, kind) => feedback.push({ message, kind }) }
    h.appConfig.methods.replayCurrent.call(ctx)

    assert.equal(h.queue.items[0].status, "speaking", "item stays active during replay")
    assert.equal(h.queue.items.length, 2, "replay does not add or remove queue entries")
    assert.equal(h.app.playbackProgress.current, 1)
    assert.deepEqual(feedback, [{ message: "Repetindo desde o início.", kind: "info" }])

    await waitFor(
        () => h.app.queueItems.every(entry => entry.status === "done") && synth.completed.length === 5,
        { message: "replayed item and next item to finish" }
    )
    assert.deepEqual(synth.completed, [chunks[0], chunks[0], chunks[1], chunks[2], "Depois."])
    assert.equal(h.engine.queue, null)
})

test("replaying works for immediate speech without queue items", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = createHarness({ synth })
    t.after(h.dispose)

    let hangFirst = true
    synth.behavior = entry => {
        if (entry.probe) return "ok"
        if (hangFirst) {
            hangFirst = false
            return "hang"
        }
        return "ok"
    }

    await h.engine.speakText("Fala imediata.")
    await waitFor(
        () => h.engine.playbackState === "speaking" && synth.spoken.length === 1,
        { message: "immediate speech speaking" }
    )
    assert.equal(h.app.queueItems.length, 0)

    assert.equal(h.services.replayCurrentSpeech(), true)
    await waitFor(
        () => synth.completed.includes("Fala imediata.") && h.engine.playbackState === "idle",
        { message: "replayed immediate speech to finish" }
    )
    assert.equal(synth.spoken.filter(text => text === "Fala imediata.").length, 2)
    assert.equal(h.app.queueItems.length, 0)
})

test("replay is rejected while idle or paused", async t => {
    const h = createHarness()
    t.after(h.dispose)

    assert.equal(h.services.replayCurrentSpeech(), false)

    h.queue.enqueue("Primeiro.")
    await waitFor(() => h.engine.playbackState === "speaking")
    assert.equal(h.queue.pauseQueue(), true)
    assert.equal(h.services.replayCurrentSpeech(), false)
    assert.equal(h.engine.playbackState, "paused")

    assert.equal(h.queue.resumeQueue(), true)
    await waitQueueFinished(h, 1)
    assert.deepEqual(h.synth.completed, ["Primeiro."])
})

test("selecting another voice during playback replays only the current chunk with the new voice", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = createHarness({ synth })
    t.after(h.dispose)

    const voiceA = { name: "Voz A", lang: "pt-BR" }
    const voiceB = { name: "Voz B", lang: "en-US" }
    h.app.voice = voiceA

    const sentences = [1, 2, 3].map(n => `Frase ${n} ${"conteudo ".repeat(14)}${n}.`)
    const text = sentences.join(" ")
    const chunks = h.splitSpeechChunks(text)
    assert.equal(chunks.length, 3)

    let hangSecond = true
    synth.behavior = entry => {
        if (entry.probe) return "ok"
        if (entry.text === chunks[1] && hangSecond) {
            hangSecond = false
            return "hang"
        }
        return "ok"
    }

    h.queue.enqueue(text)
    await waitFor(
        () => synth.completed.length === 1 && synth.spoken.length === 2 &&
            h.engine.playbackState === "speaking" && h.app.statusMessage === "On",
        { message: "second chunk speaking" }
    )
    assert.equal(h.engine.queue.index, 1)

    h.appConfig.methods.selectVoice.call(h.app, voiceB)
    assert.equal(h.app.voice, voiceB)
    assert.equal(h.queue.items[0].status, "speaking")
    assert.equal(h.app.playbackProgress.current, 2, "progress stays on the replayed chunk")

    await waitFor(
        () => synth.completed.length === 3 && h.app.queueItems.every(item => item.status === "done"),
        { message: "voice replay to finish remaining chunks" }
    )

    const audible = synth.log.filter(entry => !entry.probe)
    assert.deepEqual(synth.completed, [chunks[0], chunks[1], chunks[2]])
    assert.equal(audible.filter(entry => entry.text === chunks[0]).length, 1, "previous chunk is not repeated")
    const chunk2Attempts = audible.filter(entry => entry.text === chunks[1])
    assert.equal(chunk2Attempts.length, 2)
    assert.equal(chunk2Attempts[0].voice, voiceA)
    assert.equal(chunk2Attempts[1].voice, voiceB)
    assert.equal(audible.find(entry => entry.text === chunks[2]).voice, voiceB)
    assert.equal(h.queue.items.length, 1)
})

test("selecting the same voice during playback does not replay", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = createHarness({ synth })
    t.after(h.dispose)

    const voiceA = { name: "Voz A", lang: "pt-BR" }
    h.app.voice = voiceA
    const sentences = [1, 2, 3].map(n => `Frase ${n} ${"conteudo ".repeat(14)}${n}.`)
    const text = sentences.join(" ")
    const chunks = h.splitSpeechChunks(text)
    synth.behavior = entry => (!entry.probe && entry.text === chunks[1] ? "hang" : "ok")

    h.queue.enqueue(text)
    await waitFor(
        () => synth.completed.length === 1 && synth.spoken.length === 2 && h.engine.playbackState === "speaking",
        { message: "second chunk speaking" }
    )
    const spokenBefore = synth.spoken.length

    h.appConfig.methods.selectVoice.call(h.app, { name: "Voz A", lang: "pt-BR" })
    await delay(150)

    assert.equal(synth.spoken.length, spokenBefore)
    assert.equal(h.engine.queue.index, 1)
    assert.equal(h.queue.items[0].status, "speaking")
})

test("selecting a voice while paused does not replay, and resume uses the new voice", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = createHarness({ synth })
    t.after(h.dispose)

    const voiceA = { name: "Voz A", lang: "pt-BR" }
    const voiceB = { name: "Voz B", lang: "en-US" }
    h.app.voice = voiceA
    let hangFirst = true
    synth.behavior = entry => {
        if (entry.probe) return "ok"
        if (hangFirst) {
            hangFirst = false
            return "hang"
        }
        return "ok"
    }

    h.queue.enqueue("Fala pausada.")
    await waitFor(
        () => h.engine.playbackState === "speaking" && synth.spoken.length === 1,
        { message: "speech speaking" }
    )
    assert.equal(h.queue.pauseQueue(), true)
    const spokenBefore = synth.spoken.length

    h.appConfig.methods.selectVoice.call(h.app, voiceB)
    await delay(150)

    assert.equal(h.app.voice, voiceB)
    assert.equal(synth.spoken.length, spokenBefore)
    assert.equal(h.engine.playbackState, "paused")

    assert.equal(h.queue.resumeQueue(), true)
    await waitQueueFinished(h, 1)
    assert.deepEqual(synth.completed, ["Fala pausada."])
    const lastAudible = synth.log.filter(entry => !entry.probe).at(-1)
    assert.equal(lastAudible.voice, voiceB)
})

test("rewinding a completed item replays it and every following item in order", async t => {
    const h = createHarness()
    t.after(h.dispose)

    const first = h.queue.enqueue("Primeiro.")
    const second = h.queue.enqueue("Segundo.")
    const third = h.queue.enqueue("Terceiro.")
    await waitQueueFinished(h, 3)
    const ids = Array.from(h.queue.items, item => item.id)

    const rewind = h.queue.rewindItem(second.item.id)
    assert.equal(rewind.ok, true)
    assert.equal(rewind.started, true)
    assert.equal(rewind.item.id, second.item.id)
    assert.equal(h.queue.items.length, 3, "rewind does not add a new queue entry")
    assert.deepEqual(Array.from(h.queue.items, item => item.id), ids)
    assert.equal(h.queue.items[0].status, "done", "items before the target stay completed")

    await waitQueueFinished(h, 5)
    assert.deepEqual(h.synth.completed, [
        "Primeiro.", "Segundo.", "Terceiro.", "Segundo.", "Terceiro."
    ])
    assert.deepEqual(Array.from(h.queue.items, item => item.id), ids)
    assert.equal(first.started, true)
    assert.equal(third.started, false)
})

test("rewinding interrupts the current speech and replays through pending items", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = createHarness({ synth })
    t.after(h.dispose)

    let hangQuarto = true
    synth.behavior = entry => {
        if (!entry.probe && entry.text === "Quarto." && hangQuarto) {
            hangQuarto = false
            return "hang"
        }
        return "ok"
    }

    const first = h.queue.enqueue("Um.")
    const second = h.queue.enqueue("Dois.")
    const third = h.queue.enqueue("Três.")
    h.queue.enqueue("Quatro.")
    h.queue.enqueue("Cinco.")
    const ids = Array.from(h.queue.items, item => item.id)

    await waitFor(
        () => h.synth.completed.length === 3 &&
            h.app.queueItems[3].status === "speaking" &&
            h.engine.playbackState === "speaking",
        { message: "fourth item speaking" }
    )

    const rewind = h.queue.rewindItem(second.item.id)
    assert.equal(rewind.ok, true)
    assert.equal(rewind.started, true)
    assert.equal(h.queue.items.length, 5)
    assert.deepEqual(Array.from(h.queue.items, item => item.id), ids)

    await waitQueueFinished(h, 7)
    assert.deepEqual(h.synth.completed, [
        "Um.", "Dois.", "Três.", "Dois.", "Três.", "Quatro.", "Cinco."
    ])
    assert.equal(first.started, true)
    assert.equal(third.started, false)
    assert.equal(h.queue.items.some(item => item.status !== "done"), false)
})

test("rewinding clears errors on later items and retries them", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = createHarness({ synth })
    t.after(h.dispose)

    let failNext = true
    synth.behavior = entry => {
        if (!entry.probe && entry.text === "Falha." && failNext) return "synthesis-failed"
        return "ok"
    }

    const first = h.queue.enqueue("Início.")
    await waitQueueFinished(h, 1)
    h.queue.enqueue("Falha.")
    h.queue.enqueue("Fim.")
    await waitFor(() => h.app.queueItems[1].status === "error")

    failNext = false
    const rewind = h.queue.rewindItem(first.item.id)
    assert.equal(rewind.ok, true)
    await waitQueueFinished(h, 4)
    assert.deepEqual(h.synth.completed, ["Início.", "Início.", "Falha.", "Fim."])
    assert.equal(h.queue.items.some(item => item.status !== "done"), false)
})

test("rewinding while paused prepares the order and waits for resume", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = createHarness({ synth })
    t.after(h.dispose)

    let hangPending = true
    synth.behavior = entry => {
        if (!entry.probe && entry.text === "Pendente 1." && hangPending) {
            hangPending = false
            return "hang"
        }
        return "ok"
    }

    const first = h.queue.enqueue("Base.")
    await waitQueueFinished(h, 1)
    assert.equal(h.queue.enqueue("Pendente 1.").ok, true)
    assert.equal(h.queue.enqueue("Pendente 2.").ok, true)
    await waitFor(() => h.engine.playbackState === "speaking")
    assert.equal(h.queue.pauseQueue(), true)
    assert.equal(h.engine.playbackState, "paused")
    await delay(40)
    assert.deepEqual(h.synth.completed, ["Base."])

    const pausedRewind = h.queue.rewindItem(first.item.id)
    assert.equal(pausedRewind.ok, true)
    assert.equal(pausedRewind.started, false)
    assert.equal(h.queue.items.some(item => item.status === "speaking"), false)
    assert.deepEqual(Array.from(h.queue.items, item => item.status), ["pending", "pending", "pending"])
    assert.equal(h.app.queuePaused, true)

    h.queue.resumeQueue()
    await waitQueueFinished(h, 4)
    assert.deepEqual(h.synth.completed, [
        "Base.", "Base.", "Pendente 1.", "Pendente 2."
    ])
    assert.equal(h.app.queuePaused, false)
})

test("rewind is rejected for items that are not completed", async t => {
    const h = createHarness()
    t.after(h.dispose)

    const first = h.queue.enqueue("Primeiro.")
    const second = h.queue.enqueue("Segundo.")
    await waitFor(() => h.app.queueItems[0].status === "speaking")

    const pending = h.queue.rewindItem(second.item.id)
    assert.equal(pending.ok, false)
    assert.equal(pending.reason, "not-done")
    const speaking = h.queue.rewindItem(first.item.id)
    assert.equal(speaking.ok, false)
    assert.equal(speaking.reason, "not-done")
    assert.deepEqual(Array.from(h.queue.items, item => item.status), ["speaking", "pending"])
})

test("blank content is ignored and counts as empty", async t => {
    const h = createHarness()
    t.after(h.dispose)

    const blank = h.queue.enqueue("   ")
    assert.equal(blank.ok, false)
    assert.equal(blank.reason, "empty")
    assert.equal(h.queue.items.length, 0)
    assert.deepEqual(h.synth.log, [])
})

test("pausing during an automatic retry holds the item and resume finishes it", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = createHarness({ synth, engineTiming: { retryBaseMs: 80, retryMaxMs: 160 } })
    t.after(h.dispose)

    let failFirst = true
    synth.behavior = entry => {
        if (entry.probe) return "ok"
        if (entry.text === "Recupera." && failFirst) {
            failFirst = false
            return "synthesis-failed"
        }
        return "ok"
    }

    h.queue.enqueue("Recupera.")
    await waitFor(() => h.engine.playbackState === "retrying", { message: "automatic retry pending" })
    assert.equal(h.app.queueItems[0].status, "speaking", "item stays active during automatic retry")

    assert.equal(h.queue.pauseQueue(), true)
    await delay(180)
    assert.deepEqual(synth.completed, [])

    assert.equal(h.queue.resumeQueue(), true)
    await waitQueueFinished(h, 1)
    assert.deepEqual(synth.completed, ["Recupera."])
    assert.equal(h.app.outputNotice, null)
})

test("queue failure after automatic retry offers manual retry and resumes the queue", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = createHarness({ synth, engineTiming: { retryBaseMs: 5, retryMaxMs: 10 } })
    t.after(h.dispose)

    let fail = true
    synth.behavior = entry => (!entry.probe && fail && entry.text === "Falha." ? "network" : "ok")

    h.queue.enqueue("Falha.")
    h.queue.enqueue("Depois.")
    await waitFor(
        () => h.app.queueItems[0].status === "error" && h.app.outputNotice && h.app.outputNotice.kind === "error",
        { message: "queue item error after automatic retry" }
    )
    assert.equal(synth.spoken.filter(x => x === "Falha.").length, 2, "initial attempt plus one automatic retry")
    assert.equal(h.app.outputNotice.canRetry, true)
    assert.equal(h.app.queueItems[1].status, "pending")

    fail = false
    h.appConfig.methods.retryFailedSpeech.call({})
    await waitQueueFinished(h, 2)
    assert.deepEqual(synth.completed, ["Falha.", "Depois."])
    assert.equal(h.app.outputNotice, null)
})

test("a failed item pauses the queue and keeps the next item pending; retry resumes both", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = createHarness({ synth })
    t.after(h.dispose)

    let shouldFail = true
    synth.behavior = entry => {
        if (!entry.probe && shouldFail && entry.text === "Texto que falha.") return "synthesis-failed"
        return "ok"
    }

    const failed = h.queue.enqueue("Texto que falha.")
    const next = h.queue.enqueue("Texto seguinte.")
    assert.equal(failed.ok, true)
    assert.equal(next.ok, true)

    await waitFor(() => h.app.queueItems[0].status === "error", { message: "first item to fail" })
    await delay(80)

    assert.deepEqual(synth.completed, [])
    assert.equal(h.app.queueItems[1].status, "pending", "the next item must not play silently after a failure")
    assert.equal(h.engine.playbackState, "idle")

    const duplicateFailed = h.queue.enqueue("texto que falha.")
    assert.equal(duplicateFailed.ok, false)
    assert.equal(duplicateFailed.status, "error")

    shouldFail = false
    assert.equal(h.queue.retryItem(failed.item.id), true)
    await waitQueueFinished(h, 2)
    assert.deepEqual(h.synth.completed, ["Texto que falha.", "Texto seguinte."])
})

test("removing a failed item resumes the pending queue", async t => {
    const synth = new FakeSpeechSynthesis()
    const h = createHarness({ synth })
    t.after(h.dispose)

    synth.behavior = entry => (!entry.probe && entry.text === "Falha." ? "synthesis-failed" : "ok")

    const failed = h.queue.enqueue("Falha.")
    assert.equal(h.queue.enqueue("Depois da falha.").ok, true)
    await waitFor(() => h.app.queueItems[0].status === "error")

    assert.equal(h.queue.removeItem(failed.item.id), true)
    await waitFor(() => h.synth.completed.length === 1 && h.app.queueItems.every(i => i.status === "done"))
    assert.deepEqual(h.synth.completed, ["Depois da falha."])
    assert.equal(h.app.queueItems.length, 1)
})

test("removing a pending item and clearing queued items never removes or interrupts the current one", async t => {
    const h = createHarness()
    t.after(h.dispose)

    h.queue.enqueue("Atual.")
    const pending = h.queue.enqueue("Pendente.")
    h.queue.enqueue("Outro pendente.")

    assert.equal(h.queue.removeItem(pending.item.id), true)
    assert.deepEqual(Array.from(h.app.queueItems, item => item.text), ["Atual.", "Outro pendente."])
    assert.equal(h.queue.removeItem(h.queue.items[0].id), false, "the speaking item cannot be removed")

    h.queue.clearQueued()
    assert.deepEqual(Array.from(h.app.queueItems, item => item.status), ["speaking"])

    await waitFor(() => h.synth.completed.length === 1 && h.app.queueItems[0].status === "done")
    await delay(60)
    assert.deepEqual(h.synth.completed, ["Atual."])
})

test("abort/stop clears the queue and prevents pending items from playing", async t => {
    const h = createHarness()
    t.after(h.dispose)

    h.queue.enqueue("Primeiro.")
    h.queue.enqueue("Segundo.")
    await waitFor(() => h.engine.playbackState === "speaking" && h.synth.spoken.length === 1)

    h.services.abort()
    await delay(80)

    assert.equal(h.app.queueItems.length, 0)
    assert.equal(h.engine.playbackState, "idle")
    assert.deepEqual(h.synth.completed, [])
    assert.equal(h.synth.spoken.filter(text => text === "Segundo.").length, 0)
})

test("focus clipboard stacks content in the queue and ignores the same clipboard until it changes", async t => {
    const clipboard = { text: "Primeiro clipboard.", readText() { return Promise.resolve(this.text) } }
    const h = createHarness({ clipboard })
    t.after(h.dispose)
    h.services.app = h.app

    const first = await h.services.speakFromClipboard()
    assert.equal(first.ok, true)
    assert.equal(first.started, true)

    const whileSpeaking = await h.services.speakFromClipboard()
    assert.equal(whileSpeaking.ok, false)
    assert.equal(whileSpeaking.reason, "duplicate")
    assert.equal(whileSpeaking.status, "speaking")
    assert.equal(h.queue.items.length, 1)

    clipboard.text = "Segundo clipboard."
    const second = await h.services.speakFromClipboard()
    assert.equal(second.ok, true)
    assert.equal(second.started, false)
    assert.equal(h.app.queueItems[1].status, "pending")

    const whilePending = await h.services.speakFromClipboard()
    assert.equal(whilePending.ok, false)
    assert.equal(whilePending.reason, "duplicate")
    assert.equal(whilePending.status, "pending")
    assert.equal(h.queue.items.length, 2)

    await waitQueueFinished(h, 2)
    assert.deepEqual(h.synth.completed, ["Primeiro clipboard.", "Segundo clipboard."])

    // The same clipboard remains ignored after completion...
    const afterDone = await h.services.speakFromClipboard()
    assert.equal(afterDone.ok, false)
    assert.equal(afterDone.reason, "duplicate")
    assert.equal(afterDone.status, "done")
    await delay(60)
    assert.equal(h.synth.completed.length, 2)

    // ...until the clipboard changes and comes back later.
    clipboard.text = "Terceiro clipboard."
    const third = await h.services.speakFromClipboard()
    assert.equal(third.ok, true)
    await waitQueueFinished(h, 3)
    clipboard.text = "Segundo clipboard."
    const again = await h.services.speakFromClipboard()
    assert.equal(again.ok, true)
    await waitQueueFinished(h, 4)
    assert.deepEqual(h.synth.completed, [
        "Primeiro clipboard.",
        "Segundo clipboard.",
        "Terceiro clipboard.",
        "Segundo clipboard."
    ])
})

test("focus clipboard ignores repeated focus while a clipboard read is still pending", async t => {
    let resolveRead
    const clipboard = {
        readText() {
            return new Promise(resolve => { resolveRead = resolve })
        }
    }
    const h = createHarness({ clipboard })
    t.after(h.dispose)
    h.services.app = h.app

    const firstRead = h.services.speakFromClipboard()
    const secondRead = await h.services.speakFromClipboard()
    assert.equal(secondRead.ok, false)
    assert.equal(secondRead.reason, "busy")

    resolveRead("Leitura pendente.")
    const first = await firstRead
    assert.equal(first.ok, true)
    assert.equal(h.queue.items.length, 1)
    await waitQueueFinished(h, 1)
    assert.deepEqual(h.synth.completed, ["Leitura pendente."])
})

test("focus clipboard enqueues content even when queue mode is off and does not interrupt speech", async t => {
    const clipboard = { text: "Ambiental.", readText() { return Promise.resolve(this.text) } }
    const h = createHarness({ clipboard })
    t.after(h.dispose)
    h.services.app = h.app
    h.app.queueMode = false

    await h.services.speakFromClipboard()
    await waitFor(() => h.engine.playbackState === "speaking")

    clipboard.text = "Novo foco."
    const second = await h.services.speakFromClipboard()
    assert.equal(second.ok, true)
    assert.equal(second.started, false)
    assert.equal(h.app.queueItems[0].text, "Ambiental.")
    assert.equal(h.app.queueItems[0].status, "speaking")

    await waitQueueFinished(h, 2)
    assert.deepEqual(h.synth.completed, ["Ambiental.", "Novo foco."])
})

test("automatic focus-speak shutdown clears the queue and preserves the typed text", async t => {
    const h = createHarness()
    t.after(() => {
        clearTimeout(h.app._noticeTimer)
        h.dispose()
    })
    Object.assign(h.app, h.appConfig.methods)
    h.services.app = h.app
    h.app.focusSpeak = true
    h.app.speechContent = "Texto fornecido."

    h.queue.enqueue("Texto antigo em cache.")
    await waitQueueFinished(h, 1)
    assert.equal(h.app.queueItems.length, 1)

    h.app._disableFocusSpeakByIdle()

    assert.equal(h.app.focusSpeak, false)
    assert.equal(h.app.queueItems.length, 0)
    assert.equal(h.app.speechContent, "Texto fornecido.")
})

test("automatic shutdown clears clipboard-injected text so Ler agora reads the current clipboard", async t => {
    const clipboard = { text: "Clipboard antigo.", readText() { return Promise.resolve(this.text) } }
    const h = createHarness({ clipboard })
    t.after(() => {
        clearTimeout(h.app._noticeTimer)
        h.dispose()
    })
    Object.assign(h.app, h.appConfig.methods)
    h.services.app = h.app
    h.app.focusSpeak = true
    Object.defineProperty(h.app, "hasText", {
        configurable: true,
        get() { return this.speechContent.trim().length > 0 }
    })

    const first = await h.services.speakFromClipboard()
    assert.equal(first.ok, true)
    assert.equal(h.app.speechContent, "Clipboard antigo.")
    await waitQueueFinished(h, 1)

    h.app._disableFocusSpeakByIdle()
    assert.equal(h.app.speechContent, "")

    clipboard.text = "Clipboard novo."
    await h.app.speakNow()
    await waitFor(() => h.synth.completed.includes("Clipboard novo."), { message: "current clipboard spoken" })
    assert.equal(h.app.speechContent, "Clipboard novo.")
    await delay(40)
    assert.deepEqual(h.synth.completed, ["Clipboard antigo.", "Clipboard novo."])
})

test("enqueueText reads fresh clipboard instead of unchanged clipboard-injected text", async t => {
    const clipboard = { text: "Primeiro clipboard.", readText() { return Promise.resolve(this.text) } }
    const h = createHarness({ clipboard })
    t.after(() => {
        clearTimeout(h.app._noticeTimer)
        clearTimeout(h.app._queueFeedbackTimer)
        h.dispose()
    })
    h.synth.behavior = entry => (entry.probe ? "ok" : "hang")
    Object.assign(h.app, h.appConfig.methods)
    h.services.app = h.app
    h.app.focusSpeak = true
    Object.defineProperty(h.app, "hasText", {
        configurable: true,
        get() { return this.speechContent.trim().length > 0 }
    })

    const first = await h.services.speakFromClipboard()
    assert.equal(first.ok, true)
    await waitFor(() => h.engine.playbackState === "speaking")

    clipboard.text = "Segundo clipboard."
    await h.app.enqueueText()
    await waitFor(() => h.queue.items.length === 2, { message: "new clipboard item enqueued" })

    assert.equal(h.app.speechContent, "Segundo clipboard.")
    assert.deepEqual(Array.from(h.queue.items, item => item.text), [
        "Primeiro clipboard.",
        "Segundo clipboard."
    ])
    assert.equal(h.queue.items[0].status, "speaking")
    assert.equal(h.queue.items[1].status, "pending")
})

test("speakNow reads fresh clipboard instead of unchanged clipboard-injected text", async t => {
    const clipboard = { text: "Primeiro clipboard.", readText() { return Promise.resolve(this.text) } }
    const h = createHarness({ clipboard })
    t.after(() => {
        clearTimeout(h.app._noticeTimer)
        clearTimeout(h.app._queueFeedbackTimer)
        h.dispose()
    })
    Object.assign(h.app, h.appConfig.methods)
    h.services.app = h.app
    h.app.focusSpeak = true
    Object.defineProperty(h.app, "hasText", {
        configurable: true,
        get() { return this.speechContent.trim().length > 0 }
    })

    const first = await h.services.speakFromClipboard()
    assert.equal(first.ok, true)
    await waitQueueFinished(h, 1)

    clipboard.text = "Segundo clipboard."
    await h.app.speakNow()
    await waitFor(() => h.synth.completed.includes("Segundo clipboard."), { message: "fresh clipboard spoken" })
    assert.equal(h.app.speechContent, "Segundo clipboard.")
    await delay(40)
    assert.deepEqual(h.synth.completed, ["Primeiro clipboard.", "Segundo clipboard."])
})

test("typed text takes precedence over the clipboard when enqueueing", async t => {
    const clipboard = { text: "Clipboard novo.", readText() { return Promise.resolve(this.text) } }
    const h = createHarness({ clipboard })
    t.after(() => {
        clearTimeout(h.app._noticeTimer)
        clearTimeout(h.app._queueFeedbackTimer)
        h.dispose()
    })
    Object.assign(h.app, h.appConfig.methods)
    h.services.app = h.app
    h.app.speechContent = "Texto digitado."
    h.app.markSpeechContentEdited()
    Object.defineProperty(h.app, "hasText", {
        configurable: true,
        get() { return this.speechContent.trim().length > 0 }
    })

    await h.app.enqueueText()
    await waitQueueFinished(h, 1)

    assert.equal(h.app.speechContent, "Texto digitado.")
    assert.deepEqual(h.synth.completed, ["Texto digitado."])
})

test("automatic shutdown preserves clipboard text edited by the user", async t => {
    const clipboard = { text: "Clipboard antigo.", readText() { return Promise.resolve(this.text) } }
    const h = createHarness({ clipboard })
    t.after(() => {
        clearTimeout(h.app._noticeTimer)
        h.dispose()
    })
    Object.assign(h.app, h.appConfig.methods)
    h.services.app = h.app
    h.app.focusSpeak = true

    const first = await h.services.speakFromClipboard()
    assert.equal(first.ok, true)
    await waitQueueFinished(h, 1)

    h.app.speechContent = "Texto editado pelo usuário."
    h.app.markSpeechContentEdited()
    h.app._disableFocusSpeakByIdle()

    assert.equal(h.app.speechContent, "Texto editado pelo usuário.")
})

test("manual focus-speak shutdown preserves the queue and typed text", async t => {
    const h = createHarness()
    t.after(h.dispose)
    Object.assign(h.app, h.appConfig.methods)
    h.services.app = h.app
    h.app.focusSpeak = true
    h.app.speechContent = "Texto fornecido."

    h.queue.enqueue("Texto na fila.")
    h.app.toggleFocusSpeak()

    assert.equal(h.app.focusSpeak, false)
    assert.equal(h.app.queueItems.length, 1)
    assert.equal(h.app.speechContent, "Texto fornecido.")
})

test("ignored focus clipboard does not overwrite typed text or come back after automatic shutdown", async t => {
    const clipboard = { text: "Clipboard antigo.", readText() { return Promise.resolve(this.text) } }
    const h = createHarness({ clipboard })
    t.after(() => {
        clearTimeout(h.app._noticeTimer)
        h.dispose()
    })
    Object.assign(h.app, h.appConfig.methods)
    h.services.app = h.app
    h.app.focusSpeak = true

    const first = await h.services.speakFromClipboard()
    assert.equal(first.ok, true)
    assert.equal(h.app.speechContent, "Clipboard antigo.")
    await waitQueueFinished(h, 1)

    h.app.speechContent = "Texto fornecido."
    const duplicate = await h.services.speakFromClipboard()
    assert.equal(duplicate.ok, false)
    assert.equal(duplicate.reason, "duplicate")
    assert.equal(h.app.speechContent, "Texto fornecido.")

    h.app._disableFocusSpeakByIdle()
    assert.equal(h.app.queueItems.length, 0)

    h.app.toggleFocusSpeak()
    const afterReenable = await h.services.speakFromClipboard()
    assert.equal(afterReenable.ok, false)
    assert.equal(afterReenable.reason, "duplicate")
    assert.equal(h.app.speechContent, "Texto fornecido.")
    assert.equal(h.app.queueItems.length, 0)
    await delay(40)
    assert.deepEqual(h.synth.completed, ["Clipboard antigo."])
})

test("automatic focus-speak shutdown discards a clipboard read that is still pending", async t => {
    let resolveRead
    const clipboard = {
        readText() {
            return new Promise(resolve => { resolveRead = resolve })
        }
    }
    const h = createHarness({ clipboard })
    t.after(() => {
        clearTimeout(h.app._noticeTimer)
        h.dispose()
    })
    Object.assign(h.app, h.appConfig.methods)
    h.services.app = h.app
    h.app.focusSpeak = true
    h.app.speechContent = "Texto fornecido."

    const pending = h.services.speakFromClipboard()
    h.app._disableFocusSpeakByIdle()
    resolveRead("Leitura antiga.")

    const result = await pending
    assert.equal(result.ok, false)
    assert.equal(result.reason, "stale")
    assert.equal(h.app.speechContent, "Texto fornecido.")
    assert.equal(h.app.queueItems.length, 0)
})

test("explicit enqueue option routes submissions independently of legacy queueMode", async t => {
    const h = createHarness()
    t.after(h.dispose)
    h.services.app = h.app
    h.app.queueMode = false
    h.app.speechContent = "Via fila explícita."

    const queued = h.services.speakCurrentContent({ enqueue: true })
    assert.equal(queued.ok, true)
    assert.equal(queued.started, true)
    await waitQueueFinished(h, 1)
    assert.equal(h.queue.items.length, 1)

    h.app.queueMode = true
    h.app.speechContent = "Via imediata explícita."
    h.services.speakCurrentContent({ enqueue: false })
    await waitFor(() => h.synth.completed.includes("Via imediata explícita."), { message: "explicit immediate speech" })
    await delay(40)
    assert.equal(h.queue.items.length, 0)
})

test("services route submissions to the queue only when queue mode is on; immediate speech clears it", async t => {
    const h = createHarness()
    t.after(h.dispose)
    h.services.app = h.app
    h.app.queueMode = true

    h.app.speechContent = "Rota de fila."
    const queued = h.services.speakCurrentContent()
    assert.equal(queued.ok, true)

    const duplicate = h.services.speakCurrentContent()
    assert.equal(duplicate.ok, false)
    assert.equal(duplicate.reason, "duplicate")

    h.app.queueMode = false
    h.app.speechContent = "Fala imediata."
    h.services.speakCurrentContent()

    await waitFor(() => h.synth.completed.includes("Fala imediata."), { message: "immediate speech" })
    await delay(60)

    assert.equal(h.app.queueItems.length, 0)
    assert.deepEqual(h.synth.completed, ["Fala imediata."], "the previous queue item is replaced, not resumed")
})
