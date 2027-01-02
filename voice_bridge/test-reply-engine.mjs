import assert from "node:assert/strict"
import {
  normalizeComparable,
  isSnapshotGenerating,
  extractBaselineDiffReply,
  extractReply,
  doubaoFocusedSnapshotOk,
  watchUiaReply,
} from "./reply_engine.js"
import { speechSegments, mergeSpeechSegments } from "./stream/speech_segments.mjs"

assert.equal(normalizeComparable("  a\r\nb  "), "a\nb")

const profile = {
  id: "demo",
  name: "Demo",
  reply: {
    strategy: "baseline-diff",
    generatingRegex: /正在思考/,
    generatingButtonRegex: /^停止生成$/,
    questionPrefixRegex: /^你\s*[:：]\s*/,
    ignoreLineRegex: /^\d{1,2}:\d{2}$/,
  },
}

assert.equal(isSnapshotGenerating({ text: "正在思考中", entries: [], buttonRects: [] }, profile), true)
assert.equal(isSnapshotGenerating({ text: "完成", entries: [], buttonRects: [{ name: "停止生成" }] }, profile), true)
assert.equal(isSnapshotGenerating({ text: "完成", entries: [], buttonRects: [] }, profile), false)

const baseline = {
  elements: [
    { type: "ControlType.Text", name: "旧回答", rid: "old-1", x: 0, y: 0, w: 100, h: 20 },
  ],
}
const next = {
  elements: [
    { type: "ControlType.Text", name: "旧回答", rid: "old-1", x: 0, y: 0, w: 100, h: 20 },
    { type: "ControlType.Text", name: "新回答", rid: "new-1", x: 0, y: 100, w: 200, h: 20 },
  ],
}
const diff = extractBaselineDiffReply(next, baseline, { questionText: "你好", profile })
assert.equal(diff.ok, true)
assert.equal(diff.text, "新回答")
assert.equal(diff.entryCount, 1)

const echoOnly = {
  elements: [
    ...baseline.elements,
    { type: "ControlType.Text", name: "你：你好", rid: "new-q", x: 0, y: 100, w: 100, h: 20 },
  ],
}
const echoResult = extractBaselineDiffReply(echoOnly, baseline, { questionText: "你好", profile })
assert.equal(echoResult.ok, false)
assert.equal(echoResult.reason, "no_new_answer_text")

const ignored = {
  elements: [
    ...baseline.elements,
    { type: "ControlType.Text", name: "12:30", rid: "new-t", x: 0, y: 100, w: 50, h: 20 },
  ],
}
assert.equal(extractReply(ignored, baseline, { profile, questionText: "你好" }).ok, false)

assert.equal(doubaoFocusedSnapshotOk({
  focused: {
    enabled: true,
    hasKeyboardFocus: true,
    keyboardFocusable: true,
    offscreen: false,
    textPattern: true,
    textReadOnly: false,
    className: "tiptap ProseMirror",
  },
}), true)
assert.equal(doubaoFocusedSnapshotOk({ focused: { enabled: true } }), false)

{
  const chatgptProfile = { id: "chatgpt-desktop", name: "ChatGPT", reply: { strategy: "chatgpt-desktop", pollMs: 1, stablePolls: 1, timeoutMs: 1000 } }
  const imageReply = {
    ok: true, hwnd: 1, buttonRects: [],
    focused: { enabled: true, hasKeyboardFocus: true, keyboardFocusable: true, offscreen: false, textPattern: true, textReadOnly: false, className: "ProseMirror ProseMirror-focused", controlType: "ControlType.Edit", x: 584, y: 932, w: 713, h: 40 },
    elements: [
      { type: "ControlType.Text", name: "ChatGPT 说：", rid: "m", x: 572, y: 700, w: 2, h: 1, off: false, offscreen: false },
      { type: "ControlType.Text", name: "图片回答", rid: "a", x: 572, y: 702, w: 200, h: 21, off: false, offscreen: false },
    ],
  }
  const job = { requestId: "image-watch-01", state: "pending", partial: "", reply: "", startedAt: Date.now(), watchStartedAt: Date.now() }
  await watchUiaReply({ job, profile: chatgptProfile, uia: { snapshot: async () => imageReply }, baseline: { ok: true, hwnd: 1, elements: [] }, questionText: "", mode: "image", timeoutMs: 1000, sleep: async () => {} })
  assert.equal(job.state, "done")
  assert.equal(job.reply, "图片回答")
}

// 流式进度：生成中的每一段文字进入 partial/speechText；只要仍在生成，超时就顺延。
{
  assert.deepEqual(speechSegments("第一句。第二", false), ["第一句。"])
  assert.deepEqual(speechSegments("第一句。第二句。", false), ["第一句。", "第二句。"])
  assert.deepEqual(speechSegments("第一句。第二句。尾巴", true), ["第一句。", "第二句。", "尾巴"])
  const profile = { id: "chatgpt-desktop", name: "ChatGPT", reply: { strategy: "chatgpt-desktop", pollMs: 1, stablePolls: 2, timeoutMs: 35 } }
  const generatingText = ["你说：", "测试流式", "ChatGPT 说：", "第一句进度。", "正在思考", "复制消息"].join("\n")
  const finalText = ["你说：", "测试流式", "ChatGPT 说：", "第一句进度。", "复制消息", "ChatGPT 说：", "第二句完成。", "复制消息"].join("\n")
  const snaps = []
  for (let i = 0; i < 7; i++) snaps.push({ ok: true, hwnd: 1, text: generatingText, buttonRects: [{ name: "停止", off: false, offscreen: false }] })
  snaps.push({ ok: true, hwnd: 1, text: finalText, buttonRects: [] }, { ok: true, hwnd: 1, text: finalText, buttonRects: [] })
  let index = 0
  const job = { requestId: "stream-watch-01", state: "pending", partial: "", reply: "", startedAt: Date.now(), watchStartedAt: Date.now() }
  await watchUiaReply({ job, profile, uia: { snapshot: async () => snaps[Math.min(index++, snaps.length - 1)] }, baseline: { ok: true, hwnd: 1, elements: [] }, questionText: "测试流式", timeoutMs: 35, sleep: async () => { await new Promise(r => setTimeout(r, 8)) } })
  assert.equal(job.state, "done")
  assert.equal(job.reply, "第二句完成。")
  assert.deepEqual(job.speechSegments, ["第一句进度。", "第二句完成。"])
  assert.ok(job.progressAt >= job.watchStartedAt)
}

// 整轮结束时，桌面窗口可能把前两句进度块收起，只剩最终第三句；朗读文本不能丢前两句或第三句。
{
  const profile = { id: "chatgpt-desktop", name: "ChatGPT", reply: { strategy: "chatgpt-desktop", pollMs: 1, stablePolls: 2, timeoutMs: 1000 } }
  const doc = (...blocks) => ["你说：", "测试三轮", ...blocks.flatMap(b => ["ChatGPT 说：", b, "复制消息"])].join("\n")
  const snaps = [
    { ok: true, hwnd: 1, text: doc("第一句。"), buttonRects: [{ name: "停止" }] },
    { ok: true, hwnd: 1, text: doc("第一句。", "第二句。"), buttonRects: [{ name: "停止" }] },
    { ok: true, hwnd: 1, text: doc("第三句。"), buttonRects: [] },
    { ok: true, hwnd: 1, text: doc("第三句。"), buttonRects: [] },
  ]
  let index = 0
  const job = { requestId: "stream-collapse-01", state: "pending", partial: "", reply: "", startedAt: Date.now(), watchStartedAt: Date.now() }
  await watchUiaReply({ job, profile, uia: { snapshot: async () => snaps[Math.min(index++, snaps.length - 1)] }, baseline: { ok: true, hwnd: 1, elements: [] }, questionText: "测试三轮", timeoutMs: 1000, sleep: async () => {} })
  assert.equal(job.state, "done")
  assert.equal(job.reply, "第三句。")
  assert.deepEqual(job.speechSegments, ["第一句。", "第二句。", "第三句。"])
}

// 流式刷新时换行和短时回退不能让同一句重复入队。
{
  assert.equal(speechSegments("第一句，老豆，\n我已经收到你的测试语音了。", false).length, 1)
  assert.deepEqual(mergeSpeechSegments([], "第一句。第二", false), ["第一句。"])
  assert.deepEqual(mergeSpeechSegments(["第一句。"], "第一句。\n第二句", false), ["第一句。"])
  assert.deepEqual(mergeSpeechSegments(["第一句。"], "第一句。第二句。", false), ["第一句。", "第二句。"])
  assert.deepEqual(mergeSpeechSegments(["第一句。", "第二句。"], "第三句。", true), ["第一句。", "第二句。", "第三句。"])
}

console.log("REPLY_ENGINE_TESTS_PASS")
