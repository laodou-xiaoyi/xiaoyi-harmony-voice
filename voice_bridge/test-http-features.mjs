import assert from "node:assert/strict"
import { apply } from "./index.js"

const PORT = 17897, TOKEN = "http-features-test-token", SESSION = "test-session"
const effects = [], listeners = []
let promptCount = 0
const ctx = {
  on: (...args) => listeners.push(args),
  effect: (fn) => { const d = fn(); effects.push(d); return d },
  sessionController: { prompt: async () => { promptCount++ } },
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
try {
  await waitUp()
  const first = { text: "幂等测试", requestId: "http-idem-0001" }
  let r = await postText(first); assert.equal(r.status, 200); assert.equal(promptCount, 1)
  // Harmony 客户端统一轮询 /voice/dictate/reply；旧 DSH jobs 也必须可查。
  let legacyWaiting = await (await fetch(`http://127.0.0.1:${PORT}/voice/dictate/reply?requestId=http-idem-0001`, { headers })).json()
  assert.equal(legacyWaiting.state, "waiting")
  assert.equal(legacyWaiting.target, "dsh")
  r = await postText(first); assert.equal(r.status, 200); assert.equal(promptCount, 1, "同 requestId 同内容不得再次提示 DSH")
  r = await postText({ text: "另一段", requestId: "http-idem-0001" }); assert.equal(r.status, 409); assert.equal(promptCount, 1)
  emit({ type: "turn/start", data: { turn: 1 } })
  emit({ type: "assistant/message", data: { turn: 1, message: { content: [{ type: "text", text: "测试回复" }] } } })
  emit({ type: "turn/end", data: { turn: 1, reason: { kind: "completed" } } })
  let reply = await (await fetch(`http://127.0.0.1:${PORT}/voice/reply?requestId=http-idem-0001`, { headers })).json()
  assert.equal(reply.state, "done"); assert.equal(reply.reply, "测试回复")
  let legacyDone = await (await fetch(`http://127.0.0.1:${PORT}/voice/dictate/reply?requestId=http-idem-0001`, { headers })).json()
  assert.equal(legacyDone.state, "done"); assert.equal(legacyDone.reply, "测试回复")
  emit({ type: "turn/start", data: { turn: 2 } })
  r = await postText({ text: "忙时发送", requestId: "http-busy-0001" }); assert.equal(r.status, 409)
  let busy = await r.json(); assert.equal(busy.code, "DSH_BUSY"); assert.equal(promptCount, 1)
  emit({ type: "turn/end", data: { turn: 2, reason: { kind: "completed" } } })
  let health = await (await fetch(`http://127.0.0.1:${PORT}/voice/health`)).json()
  assert.equal(health.active, false); assert.equal(health.runningDshTurns, 0)
  console.log("HTTP_FEATURE_TESTS_PASS")
} finally {
  for (const d of effects) { try { await d() } catch {} }
}
