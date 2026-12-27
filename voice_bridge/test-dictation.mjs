// Standalone dictation endpoint tests on 127.0.0.1:17891 with a stub injector.
// Run: node test-dictation.mjs   (no real keyboard input is sent by this test)
import http from "node:http"
import assert from "node:assert/strict"
import { createDictationService } from "./dictation.js"

const PORT = 17891
const TOKEN = "dictation-unit-test-token"
const secretText = "密秘听写标记，测试。\n第二行！"
const calls = []
let mode = "success"
let releaseBusy = null
let nowValue = 1000
const logs = []
const inject = async (text) => {
  calls.push(text)
  if (mode === "busy") await new Promise((resolve) => { releaseBusy = resolve })
  if (mode === "fail") {
    const e = new Error("电脑当前没有可写入的前台窗口。请先点一下记事本/WPS的光标再说。")
    e.code = "NO_FOREGROUND"; e.status = 422
    throw e
  }
  return { ok: true, chars: text.length, newlines: 0 }
}
const service = createDictationService({ inject, now: () => nowValue, log: (s) => logs.push(s), ttlMs: 1000, maxDedupe: 4 })
let lastDictation = null

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://127.0.0.1:" + PORT)
    // Same guard shape as index.js: every /voice/* except /voice/health needs the token.
    if (url.pathname.startsWith("/voice/") && url.pathname !== "/voice/health") {
      const supplied = String(req.headers["x-xiaoyi-token"] || url.searchParams.get("token") || "")
      if (TOKEN && supplied !== TOKEN) { send(res, 401, { ok: false, state: "error", code: "unauthorized", error: "unauthorized" }); return }
    }
    if (req.method === "GET" && url.pathname === "/voice/health") { send(res, 200, { ok: true, active: null, dictationStub: true }); return }
    if (req.method === "POST" && url.pathname === "/voice/dictate") {
      let payload
      try { payload = JSON.parse(await readBody(req)) } catch { send(res, 400, { ok: false, state: "error", code: "bad_request", error: "请求不是合法的 JSON" }); return }
      const out = await service.dictation(payload)
      lastDictation = out
      send(res, out.status, out.body)
      return
    }
    send(res, 404, { ok: false, state: "error", error: "not found" })
  } catch (e) { send(res, 500, { ok: false, state: "error", error: "test server error" }) }
})
function send(res, status, body) { const b = JSON.stringify(body); res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(b), connection: "close" }); res.end(b) }
function readBody(req) { return new Promise((resolve, reject) => { const chunks = []; let n = 0; req.on("data", (c) => { n += c.length; if (n > 64 * 1024) reject(new Error("too big")); else chunks.push(c) }); req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8"))) ; req.on("error", reject) }) }
async function post(bodyObj, headers = { "x-xiaoyi-token": TOKEN }) {
  const r = await fetch("http://127.0.0.1:" + PORT + "/voice/dictate", { method: "POST", headers: { "content-type": "application/json; charset=utf-8", ...headers }, body: JSON.stringify(bodyObj), signal: AbortSignal.timeout(5000) })
  return { status: r.status, body: await r.json() }
}
function deferred() { let resolve; const promise = new Promise((r) => { resolve = r }); return { promise, resolve } }
try {
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(PORT, "127.0.0.1", resolve) })
  let h = await fetch("http://127.0.0.1:" + PORT + "/voice/health")
  assert.equal(h.status, 200)
  const hb = await h.json(); assert.equal(hb.dictationStub, true)
  let r = await post({ text: secretText, requestId: "rid-auth-0001" }, {})
  assert.equal(r.status, 401); assert.equal(calls.length, 0)
  r = await post({ text: "x", requestId: "bad" })
  assert.equal(r.status, 400)
  r = await post({ text: "   ", requestId: "rid-empty-001" }); assert.equal(r.status, 400); assert.equal(calls.length, 0)
  r = await post({ text: "a".repeat(2001), requestId: "rid-toolong-01" }); assert.equal(r.status, 400); assert.equal(r.body.code, "text_too_long")
  r = await post({ text: secretText, requestId: "rid-good-0001" })
  assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.state, "injected"); assert.equal(r.body.chars, secretText.length); assert.equal(r.body.newlines, 1); assert.equal(calls.length, 1); assert.equal(calls[0], secretText)
  const first = JSON.stringify(r.body)
  r = await post({ text: secretText, requestId: "rid-good-0001" }); assert.equal(r.status, 200); assert.equal(JSON.stringify(r.body), first); assert.equal(calls.length, 1)
  r = await post({ text: "另一段文字", requestId: "rid-good-0001" }); assert.equal(r.status, 409); assert.equal(r.body.code, "request_conflict"); assert.equal(calls.length, 1)
  // TTL: after expiry same id becomes usable again (this is a deliberate single-use window, not a retry).
  nowValue += 1001
  r = await post({ text: "TTL后新句子", requestId: "rid-good-0001" }); assert.equal(r.status, 200); assert.equal(calls.length, 2)
  // In-flight busy -> 409, then release -> original succeeds; a later new id works.
  mode = "busy"; const gate = deferred()
  const p1 = post({ text: "忙时第一句", requestId: "rid-busy-0001" })
  for (let i = 0; i < 200 && !releaseBusy; i++) await new Promise((x) => setTimeout(x, 5))
  assert.equal(typeof releaseBusy, "function")
  const p2 = post({ text: "忙时第二句", requestId: "rid-busy-0002" }); r = await p2; assert.equal(r.status, 409); assert.equal(r.body.code, "dictation_busy")
  releaseBusy(); const p1r = await p1; assert.equal((await p1r).status, 200); releaseBusy = null
  mode = "success"; r = await post({ text: "忙完了新一句", requestId: "rid-afterbusy-1" }); assert.equal(r.status, 200); assert.equal(calls.length, 4)
  // Injector failure -> 422 human error, text not in logs or response payload.
  mode = "fail"; r = await post({ text: "失败句不应出现日志", requestId: "rid-fail-0001" }); assert.equal(r.status, 422); assert.equal(r.body.code, "NO_FOREGROUND"); assert.ok(r.body.error.includes("前台窗口")); assert.ok(!JSON.stringify(r.body).includes("失败句")); assert.equal(calls.length, 5)
  assert.ok(logs.length >= 1); assert.ok(logs.every((s) => !s.includes("密秘听写标记") && !s.includes("失败句") && !s.includes("TTL后")), "dictation text must not be logged")
  console.log("DICTATION_UNIT_TESTS_PASS", { checks: "auth/400/200/dedupe/conflict/ttl/busy/error/no-text-in-log", calls: calls.length, logLines: logs.length })
  console.log("sample log:", logs[0])
} finally {
  await new Promise((resolve) => server.close(resolve))
}
