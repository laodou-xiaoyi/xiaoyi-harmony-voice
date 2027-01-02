import assert from "node:assert/strict"
import { apply, normalizeImagePrompt, buildDshAttachmentPrompt } from "./index.js"

const PORT = 17897, TOKEN = "http-features-test-token", SESSION = "test-session"
const effects = [], listeners = [], prompts = []
let promptCount = 0
const ctx = {
  on: (...args) => listeners.push(args),
  effect: (fn) => { const d = fn(); effects.push(d); return d },
  sessionController: { prompt: async (req) => { promptCount++; prompts.push(req) } },
}
apply(ctx, { port: PORT, host: "127.0.0.1", token: TOKEN, sessionId: SESSION, localStorageDir: "D:/nonexistent-http-test" })
const headers = { "Content-Type": "application/json", "X-Xiaoyi-Token": TOKEN }
const postText = (body) => fetch(`http://127.0.0.1:${PORT}/voice/text`, { method: "POST", headers, body: JSON.stringify(body) })
async function waitUp() {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/voice/health`)).ok) return } catch {} await new Promise(r => setTimeout(r, 50)) }
  throw new Error("server did not start")
}
function emit(event) {
  for (const [name, fn] of listeners) if (name === "session/event") fn({ id: SESSION }, event)
}
function emitAgent(frame) {
  for (const [name, fn] of listeners) if (name === "agent/assistant-stream") fn({ agent: { session: { id: SESSION } }, frame })
}
try {
  await waitUp()
  assert.equal(normalizeImagePrompt(" 第一行\n第二行\t "), "第一行 第二行")
  assert.equal(normalizeImagePrompt("x".repeat(600)).length, 500)
  assert.equal(buildDshAttachmentPrompt("photo.jpg", true), "看这张图片（read_image）：photo.jpg")
  assert.ok(buildDshAttachmentPrompt("photo.jpg", true, "请简短回答").endsWith("photo.jpg\n请简短回答"))
  assert.ok(buildDshAttachmentPrompt("report.pdf", false, "总结重点").endsWith("report.pdf\n总结重点"))
  let blocked = await fetch(`http://127.0.0.1:${PORT}/voice/debug`, { headers })
  assert.equal(blocked.status, 404)
  assert.equal((await blocked.json()).code, "ROUTE_NOT_ALLOWED")
  const first = { text: "幂等测试", requestId: "http-idem-0001" }
  let r = await postText(first); assert.equal(r.status, 200); assert.equal(promptCount, 1)
  assert.equal(prompts[0].content[0].text, "幂等测试", "/voice/text 必须原样送入 DSH，不加前缀和附加说明")
  // Harmony 客户端统一轮询 /voice/dictate/reply；旧 DSH jobs 也必须可查。
  let legacyWaiting = await (await fetch(`http://127.0.0.1:${PORT}/voice/dictate/reply?requestId=http-idem-0001`, { headers })).json()
  assert.equal(legacyWaiting.state, "waiting")
  assert.equal(legacyWaiting.target, "dsh")
  assert.ok(Array.isArray(legacyWaiting.speechSegments)); assert.ok(legacyWaiting.progressAt > 0)
  r = await postText(first); assert.equal(r.status, 200); assert.equal(promptCount, 1, "同 requestId 同内容不得再次提示 DSH")
  r = await postText({ text: "另一段", requestId: "http-idem-0001" }); assert.equal(r.status, 409); assert.equal(promptCount, 1)
  emit({ type: "turn/start", data: { turn: 1 } })
  emit({ type: "assistant/message", data: { turn: 1, message: { content: [{ type: "text", text: "测试回复" }] } } })
  emit({ type: "turn/end", data: { turn: 1, reason: { kind: "completed" } } })
  let legacyDone = await (await fetch(`http://127.0.0.1:${PORT}/voice/dictate/reply?requestId=http-idem-0001`, { headers })).json()
  assert.equal(legacyDone.state, "done"); assert.equal(legacyDone.reply, "测试回复")
  assert.deepEqual(legacyDone.speechSegments, ["测试回复"])
  emit({ type: "turn/start", data: { turn: 2 } })
  r = await postText({ text: "忙时发送", requestId: "http-busy-0001" }); assert.equal(r.status, 409)
  let busy = await r.json(); assert.equal(busy.code, "DSH_BUSY"); assert.equal(promptCount, 1)
  emit({ type: "turn/end", data: { turn: 2, reason: { kind: "completed" } } })
  // DSH 插件模式使用旧 jobs 通道时，/voice/dictate/reply 也必须带 partial 字段，
  // 否则鸿蒙端在等待期间看不到流式中间文字。
  r = await postText({ text: "流式测试", requestId: "http-partial-0001" })
  assert.equal(r.status, 200); assert.equal(promptCount, 2)
  emit({ type: "turn/start", data: { turn: 3 } })
  emitAgent({ type: "start", turn: 3, attemptId: "att-3" })
  emitAgent({ type: "chunk", attemptId: "att-3", chunk: { type: "text-delta", text: "部分回复" } })
  let partialResp = await (await fetch(`http://127.0.0.1:${PORT}/voice/dictate/reply?requestId=http-partial-0001`, { headers })).json()
  assert.equal(partialResp.state, "partial")
  assert.equal(partialResp.text, "部分回复")
  assert.equal(partialResp.partial, "部分回复")
  assert.ok(Array.isArray(partialResp.speechSegments)); assert.ok(partialResp.progressAt > 0)
  emit({ type: "assistant/message", data: { turn: 3, message: { content: [{ type: "text", text: "部分回复" }] } } })
  emit({ type: "turn/end", data: { turn: 3, reason: { kind: "completed" } } })
  let partialDone = await (await fetch(`http://127.0.0.1:${PORT}/voice/dictate/reply?requestId=http-partial-0001`, { headers })).json()
  assert.equal(partialDone.state, "done"); assert.deepEqual(partialDone.speechSegments, ["部分回复"])
  let health = await (await fetch(`http://127.0.0.1:${PORT}/voice/health`)).json()
  assert.equal(health.active, false); assert.equal(health.runningDshTurns, 0)
  assert.ok(health.metrics.requests > 0)
  assert.equal(health.metrics.modelCalls, 2)
  assert.ok(health.metrics.avgMs >= 0)
  assert.ok(health.metrics.p95Ms >= 0)
  assert.ok(health.metrics.errorRatePercent > 0)
  assert.equal(health.metrics.directPaidApiCostUsd, 0)
  console.log("HTTP_FEATURE_TESTS_PASS")
} finally {
  for (const d of effects) { try { await d() } catch {} }
}
