import assert from "node:assert/strict"
import {
  normalizeComparable,
  isSnapshotGenerating,
  extractBaselineDiffReply,
  extractReply,
  doubaoFocusedSnapshotOk,
} from "./reply_engine.js"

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

console.log("REPLY_ENGINE_TESTS_PASS")
