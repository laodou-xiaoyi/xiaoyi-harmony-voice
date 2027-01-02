import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  createWorkbuddyTurnState,
  processWorkbuddyLine,
  snapshotWorkbuddySessions,
  extractWorkbuddyUserQuery,
  extractWorkbuddyAssistantText,
  hasWorkbuddyAttachment,
  watchWorkbuddyReply,
} from "./workbuddy_desktop.js"

const crid = "req-wb-0001"
const userLine = JSON.stringify({
  type: "message",
  role: "user",
  content: [{ type: "input_text", text: "<user_query>只回复：桌面通道正常</user_query>" }],
  providerData: { conversationRequestId: crid },
})
const progressLine = JSON.stringify({
  type: "message",
  role: "assistant",
  status: "completed",
  content: [{ type: "output_text", text: "我先确认一下。" }],
  providerData: { conversationRequestId: crid },
})
const streamingLine = JSON.stringify({
  type: "message",
  role: "assistant",
  status: "streaming",
  content: [{ type: "output_text", text: "正在处理第一步。" }],
  providerData: { conversationRequestId: crid },
})
const finalLine = JSON.stringify({
  type: "message",
  role: "assistant",
  status: "completed",
  content: [{ type: "output_text", text: "桌面通道正常" }],
  providerData: { conversationRequestId: crid },
})
const terminalLine = JSON.stringify({
  type: "acp-terminal-state",
  requestId: crid,
  rootRequestId: crid,
  stopReason: "end_turn",
})

assert.equal(extractWorkbuddyUserQuery(JSON.parse(userLine).content), "只回复：桌面通道正常")
assert.equal(extractWorkbuddyAssistantText(JSON.parse(finalLine).content), "桌面通道正常")

const state = createWorkbuddyTurnState()
processWorkbuddyLine(state, userLine, "只回复：桌面通道正常")
processWorkbuddyLine(state, streamingLine, "只回复：桌面通道正常")
assert.equal(state.lastAssistant, "正在处理第一步。")
assert.equal(state.done, false)
processWorkbuddyLine(state, progressLine, "只回复：桌面通道正常")
assert.equal(state.matched, true)
assert.equal(state.done, false)
processWorkbuddyLine(state, finalLine, "只回复：桌面通道正常")
processWorkbuddyLine(state, terminalLine, "只回复：桌面通道正常")
assert.equal(state.done, true)
assert.equal(state.lastAssistant, "桌面通道正常")

// 图片消息没有普通 user_query：附件模式下按 image_blob_ref 命中本轮。
const imageUserLine = JSON.stringify({
  type: "message",
  role: "user",
  content: [
    { type: "input_text", text: "<user_query>@image#1:Clipboard_Screenshot.png</user_query>" },
    { type: "image_blob_ref", original_filename: "Clipboard_Screenshot.png" },
  ],
  providerData: { conversationRequestId: "req-wb-image-1" },
})
const imageState = createWorkbuddyTurnState()
processWorkbuddyLine(imageState, userLine, "", { matchAnyUser: true, requireAttachment: true })
assert.equal(imageState.matched, false, "普通纯文本用户消息不能误命中附件模式")
processWorkbuddyLine(imageState, imageUserLine, "", { matchAnyUser: true, requireAttachment: true })
assert.equal(imageState.matched, true)
const imageAssistant = JSON.stringify({
  type: "message",
  role: "assistant",
  status: "completed",
  content: [{ type: "output_text", text: "图片已收到" }],
  providerData: { conversationRequestId: "req-wb-image-1" },
})
const imageTerminal = JSON.stringify({ type: "acp-terminal-state", requestId: "req-wb-image-1", stopReason: "end_turn" })
processWorkbuddyLine(imageState, imageAssistant, "", { matchAnyUser: true, requireAttachment: true })
processWorkbuddyLine(imageState, imageTerminal, "", { matchAnyUser: true, requireAttachment: true })
assert.equal(imageState.done, true)
assert.equal(imageState.lastAssistant, "图片已收到")

// cb_summary / system-reminder 里可能出现历史 @image# 或文件路径，不能误当成新附件。
const summaryLine = JSON.stringify({
  type: "message",
  role: "user",
  content: [{ type: "input_text", text: "<cb_summary>\n历史摘要：@image#1:old.png\n</cb_summary>" }],
  providerData: { conversationRequestId: "req-wb-summary" },
})
assert.equal(hasWorkbuddyAttachment(JSON.parse(summaryLine).content), false)
const summaryState = createWorkbuddyTurnState()
processWorkbuddyLine(summaryState, summaryLine, "", { matchAnyUser: true, requireAttachment: true })
assert.equal(summaryState.matched, false, "cb_summary 不能误命中附件模式")

const oldUserLine = JSON.stringify({
  type: "message",
  role: "user",
  timestamp: 1000,
  content: [{ type: "input_text", text: "<user_query>@image#1:old.png</user_query>" }],
})
const timestampState = createWorkbuddyTurnState()
processWorkbuddyLine(timestampState, oldUserLine, "", { matchAnyUser: true, requireAttachment: true, minTimestamp: 5000 })
assert.equal(timestampState.matched, false, "时间戳早于本次监听的旧消息不能命中")
const freshUserLine = JSON.stringify({
  type: "message",
  role: "user",
  timestamp: 6000,
  content: [{ type: "input_text", text: "<user_query>@image#1:new.png</user_query>" }],
})
processWorkbuddyLine(timestampState, freshUserLine, "", { matchAnyUser: true, requireAttachment: true, minTimestamp: 5000 })
assert.equal(timestampState.matched, true)

const fileUserLine = JSON.stringify({
  type: "message",
  role: "user",
  content: [{ type: "input_text", text: "<user_query>@\"C:/Users/dhs51/AppData/Local/Temp/xiaoyi_file_test.txt\"</user_query>" }],
  providerData: { conversationRequestId: "req-wb-file-1" },
})
const fileState = createWorkbuddyTurnState()
processWorkbuddyLine(fileState, fileUserLine, "", { matchAnyUser: true, requireAttachment: true })
assert.equal(fileState.matched, true)

const root = fs.mkdtempSync(path.join(os.tmpdir(), "xiaoyi-wb-test-"))
try {
  const project = path.join(root, "project-a")
  fs.mkdirSync(project, { recursive: true })
  const baseline = snapshotWorkbuddySessions(root)
  const sessionFile = path.join(project, "new-session.jsonl")
  const watcher = watchWorkbuddyReply({
    root,
    baseline,
    text: "只回复：桌面通道正常",
    timeoutMs: 2500,
    pollMs: 20,
  })
  setTimeout(() => {
    fs.writeFileSync(sessionFile, [userLine, progressLine, finalLine, terminalLine].join("\n") + "\n", "utf8")
  }, 60)
  const result = await watcher
  assert.equal(result.ok, true)
  assert.equal(result.text, "桌面通道正常")
  assert.equal(result.reason, "end_turn")

  // 流式消息分多次写入时，job.partial 保持累计进度，不能在新消息到来时覆盖前面已经读出的句子。
  const streamFile = path.join(project, "stream-session.jsonl")
  const streamBase = snapshotWorkbuddySessions(root)
  const streamJob = { state: "pending", partial: "" }
  const streamWatcher = watchWorkbuddyReply({ root, baseline: streamBase, text: "只回复：桌面通道正常", job: streamJob, timeoutMs: 2500, pollMs: 20 })
  setTimeout(() => fs.writeFileSync(streamFile, [userLine, streamingLine].join("\n") + "\n", "utf8"), 20)
  setTimeout(() => fs.appendFileSync(streamFile, progressLine + "\n", "utf8"), 90)
  setTimeout(() => fs.appendFileSync(streamFile, finalLine + "\n", "utf8"), 160)
  setTimeout(() => fs.appendFileSync(streamFile, terminalLine + "\n", "utf8"), 240)
  const streamResult = await streamWatcher
  assert.equal(streamResult.ok, true)
  assert.equal(streamResult.text, "桌面通道正常")
  assert.ok(streamJob.partial.includes("我先确认一下。") && streamJob.partial.includes("桌面通道正常"), "流式进度必须累计并包含最终句")

  // Existing session appended after baseline must also work.
  const existing = path.join(project, "existing.jsonl")
  fs.writeFileSync(existing, "", "utf8")
  const baseline2 = snapshotWorkbuddySessions(root)
  const secondText = "第二段桌面测试"
  const secondUser = userLine.replace("只回复：桌面通道正常", secondText)
  const secondFinal = finalLine.replace("桌面通道正常", "第二段回复")
  const secondWatcher = watchWorkbuddyReply({
    root,
    baseline: baseline2,
    text: secondText,
    timeoutMs: 2500,
    pollMs: 20,
  })
  setTimeout(() => {
    fs.appendFileSync(existing, [secondUser, secondFinal, terminalLine].join("\n") + "\n", "utf8")
  }, 80)
  const second = await secondWatcher
  assert.equal(second.ok, true)
  assert.equal(second.text, "第二段回复")

  // 两个 WorkBuddy 会话同时出现附件消息时，必须选时间最接近本次发送的会话。
  const raceDir = path.join(root, "project-race")
  fs.mkdirSync(raceDir, { recursive: true })
  const distractorFile = path.join(raceDir, "distractor.jsonl")
  const targetFile = path.join(raceDir, "target.jsonl")
  const baseline3 = snapshotWorkbuddySessions(root)
  const now = Date.now()
  const distractorUser = JSON.stringify({
    type: "message",
    role: "user",
    timestamp: now - 3500,
    content: [{ type: "input_text", text: "<user_query>@image#1:distractor.png</user_query>" }],
    providerData: { conversationRequestId: "req-wb-distractor" },
  })
  const distractorAssistant = JSON.stringify({
    type: "message",
    role: "assistant",
    status: "completed",
    timestamp: now - 3000,
    content: [{ type: "output_text", text: "干扰会话" }],
    providerData: { conversationRequestId: "req-wb-distractor" },
  })
  const distractorTerminal = JSON.stringify({ type: "acp-terminal-state", requestId: "req-wb-distractor", stopReason: "end_turn" })
  const targetUser = JSON.stringify({
    type: "message",
    role: "user",
    timestamp: now,
    content: [{ type: "input_text", text: "<user_query>@image#1:target.png</user_query>" }],
    providerData: { conversationRequestId: "req-wb-target" },
  })
  const targetAssistant = JSON.stringify({
    type: "message",
    role: "assistant",
    status: "completed",
    timestamp: now + 100,
    content: [{ type: "output_text", text: "目标会话回复" }],
    providerData: { conversationRequestId: "req-wb-target" },
  })
  const targetTerminal = JSON.stringify({ type: "acp-terminal-state", requestId: "req-wb-target", stopReason: "end_turn" })
  const raceWatcher = watchWorkbuddyReply({
    root,
    baseline: baseline3,
    text: "",
    matchAnyUser: true,
    requireAttachment: true,
    timeoutMs: 3500,
    pollMs: 20,
    settleMs: 250,
  })
  setTimeout(() => {
    fs.appendFileSync(distractorFile, [distractorUser, distractorAssistant, distractorTerminal].join("\n") + "\n", "utf8")
  }, 30)
  setTimeout(() => {
    fs.appendFileSync(targetFile, [targetUser, targetAssistant, targetTerminal].join("\n") + "\n", "utf8")
  }, 90)
  const race = await raceWatcher
  assert.equal(race.ok, true, "并发会话应返回成功")
  assert.equal(race.text, "目标会话回复", "应选中时间最接近本次发送的会话")
  assert.ok(race.sessionFile.endsWith("target.jsonl"), "不能误锁干扰会话")
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}

console.log("WORKBUDDY_DESKTOP_TESTS_PASS")
