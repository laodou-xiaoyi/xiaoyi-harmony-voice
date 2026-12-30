import assert from "node:assert/strict"
import {
  apply,
  MAX_LIVE_TEXT_CHARS,
  isLiveDictationEligible,
  shouldStartLiveDictation,
  isConfirmedAiTarget,
  shouldProxyDshDesktop,
  isLiveTextTooLong,
  buildDshAttachmentPrompt,
} from "./index.js"
import { syncUpdateTimeoutMs } from "./dictation.js"

assert.equal(MAX_LIVE_TEXT_CHARS, 1000)
assert.equal(isLiveDictationEligible(null), true, "普通编辑框应进入实时听写")
assert.equal(isLiveDictationEligible({ id: "wechat", send: false }), false, "微信等已识别聊天窗口不能误入实时听写")
assert.equal(isLiveDictationEligible({ id: "web-kimi", send: false }), false, "网页 AI 窗口不能误入实时听写")
assert.equal(isLiveDictationEligible({ id: "dsh", send: true }), false)
assert.equal(shouldStartLiveDictation({}, null), false, "主按钮不能因检测失败自动进入听写")
assert.equal(shouldStartLiveDictation({ explicitLive: true }, null), true, "用户明确选择听写且目标是普通输入框时才进入")
assert.equal(shouldStartLiveDictation({ explicitLive: true }, { id: "chatgpt-desktop", send: true }), false, "明确听写也不能误写 AI 对话窗口")
assert.equal(isConfirmedAiTarget(null), false, "普通窗口不能走 AI 主按钮")
assert.equal(isConfirmedAiTarget({ id: "wechat", send: false, reply: null }), false, "只写不回复的窗口不能走 AI 主按钮")
assert.equal(isConfirmedAiTarget({ id: "chatgpt-desktop", send: true, reply: { strategy: "chatgpt-desktop" } }), true, "已确认的 AI 对话窗口可以接收主按钮文本")
assert.equal(shouldProxyDshDesktop(true, { id: "dsh" }, { dshPluginUrl: "http://127.0.0.1:17890", dshPluginToken: "x" }), true, "独立桥的 DSH 前台必须转给桌面桥")
assert.equal(shouldProxyDshDesktop(true, { id: "dsh" }, { dshPluginUrl: "", dshPluginToken: "" }), false, "未配置桌面桥时不能假装可用")
assert.equal(shouldProxyDshDesktop(false, { id: "dsh" }, { dshPluginUrl: "http://127.0.0.1:17890", dshPluginToken: "x" }), false, "DSH 插件自身不能递归代理")
assert.equal(isLiveTextTooLong("a".repeat(1000)), false)
assert.equal(isLiveTextTooLong("a".repeat(1001)), true)
assert.equal(isLiveTextTooLong("a".repeat(4000)), true)
assert.ok(syncUpdateTimeoutMs("a".repeat(1000), 12000) >= 19000, "1000 字实时更新应给足注入超时")
assert.ok(syncUpdateTimeoutMs("a".repeat(4000), 12000) >= 19000, "超长文本按上限计算超时")
assert.equal(syncUpdateTimeoutMs("", 12000), 12000)

const photoPrompt = buildDshAttachmentPrompt("C:/tmp/photo.jpg", true)
assert.ok(photoPrompt.includes("read_image") && photoPrompt.includes("C:/tmp/photo.jpg"))
assert.ok(!photoPrompt.includes("P30语音输入"))
const filePrompt = buildDshAttachmentPrompt("C:/tmp/note.txt", false)
assert.ok(filePrompt.includes("C:/tmp/note.txt") && !filePrompt.includes("read_image"))

const PORT = 17895, TOKEN = "live-dictation-test-token"
const effects = [], listeners = []
const ctx = {
  on: (...args) => listeners.push(args),
  effect: (fn) => { const d = fn(); effects.push(d); return d },
  sessionController: { prompt: async () => { throw new Error("unused") } },
}
apply(ctx, { port: PORT, host: "127.0.0.1", token: TOKEN, sessionId: "live-test-session", localStorageDir: "D:/nonexistent-live-test" })
const headers = { "Content-Type": "application/json", "X-Xiaoyi-Token": TOKEN }

async function waitUp() {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/voice/health`)).ok) return } catch {}
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error("live dictation test server did not start")
}

try {
  await waitUp()
  // 未带口令必须拒绝
  let res = await fetch(`http://127.0.0.1:${PORT}/voice/live/update`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: "x", text: "abc" }),
  })
  assert.equal(res.status, 401, "实时听写接口必须校验口令")

  // 未开始或会话失效必须返回 409
  res = await fetch(`http://127.0.0.1:${PORT}/voice/live/update`, {
    method: "POST",
    headers,
    body: JSON.stringify({ sessionId: "missing-session", text: "abc" }),
  })
  assert.equal(res.status, 409)
  let body = await res.json()
  assert.equal(body.code, "SYNC_NOT_STARTED")

  res = await fetch(`http://127.0.0.1:${PORT}/voice/live/end`, {
    method: "POST",
    headers,
    body: JSON.stringify({ sessionId: "missing-session" }),
  })
  assert.equal(res.status, 200)
  body = await res.json()
  assert.equal(body.state, "ended")

  console.log("LIVE_DICTATION_TESTS_PASS")
} finally {
  for (const d of effects) { try { await d() } catch {} }
}
