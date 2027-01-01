import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { resolveOrcaSessionDb, snapshotOrcaSessions, watchOrcaReply } from "./orca_desktop.js"

assert.equal(resolveOrcaSessionDb({ orcaSessionDb: "C:/tmp/orca.db" }), "C:/tmp/orca.db")
assert.equal(resolveOrcaSessionDb({}, { APPDATA: "C:/AppData" }, "C:/Users/demo"), path.join("C:/AppData", "orca", "agent-session-domain.db"))

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "xiaoyi-orca-test-"))
const dbPath = path.join(tempDir, "agent-session-domain.db")
const db = new DatabaseSync(dbPath)
db.exec("create table journal_items (session_id text, sequence integer, kind text, message_role text, prompt integer default 0, assistant_prose integer default 0, payload_json text)")

function addRow({ session = "session-a", sequence, kind = "message", role = null, prompt = 0, prose = 0, body = {} }) {
  db.prepare("insert into journal_items (session_id, sequence, kind, message_role, prompt, assistant_prose, payload_json) values (?, ?, ?, ?, ?, ?, ?)")
    .run(session, sequence, kind, role, prompt, prose, JSON.stringify({ body }))
}
function addUser(sequence, itemId, text, session = "session-a") {
  db.prepare("insert into journal_items (session_id, sequence, kind, message_role, prompt, assistant_prose, payload_json) values (?, ?, 'message', 'user', 1, 0, ?)")
    .run(session, sequence, JSON.stringify({ itemId, revision: 0, body: { role: "user", blocks: [{ type: "text", text }] } }))
}
function addProse(sequence, text, session = "session-a", state = "completed") {
  const info = db.prepare("insert into journal_items (session_id, sequence, kind, message_role, prompt, assistant_prose, payload_json) values (?, ?, 'message', 'assistant', 0, 1, ?)")
    .run(session, sequence, JSON.stringify({ body: { blocks: [{ type: "text", text }], state } }))
  return Number(info.lastInsertRowid)
}
function updateProse(rowid, text, session = "session-a", state = "completed") {
  db.prepare("update journal_items set payload_json=? where rowid=?")
    .run(JSON.stringify({ body: { blocks: [{ type: "text", text }], state } }), rowid)
}
function addTurn(sequence, userItemId, session = "session-a", outcome = "success") {
  addRow({ session, sequence, kind: "turn", body: { state: "completed", outcome, userItemId } })
}

try {
  addUser(1, "old-user", "旧问题")
  addTurn(2, "old-user")
  addProse(3, "旧回复")
  const firstBaseline = snapshotOrcaSessions(dbPath)
  assert.equal(firstBaseline.cutoff, 3)

  const firstText = "请只回复：Orca最终正文"
  const watcher = watchOrcaReply({
    dbPath,
    baseline: firstBaseline,
    text: firstText,
    timeoutMs: 3000,
    pollMs: 20,
    settleMs: 500,
  })
  setTimeout(() => {
    addUser(1, "bg-user", firstText + "（干扰）", "session-background")
    addTurn(2, "bg-user", "session-background")
    addProse(3, "干扰会话的回复", "session-background")
    addRow({ sequence: 4, role: "reasoning", body: { blocks: [{ type: "text", text: "2027年1月1日星期五 08:07:05 停止生成" }] } })
    addRow({ sequence: 5, kind: "tool-call", body: { name: "shell", state: "completed" } })
    addUser(6, "user-1", firstText)
    addProse(7, "我先检查一下。")
    addProse(9, "Orca最终正文")
    addTurn(8, "user-1")
  }, 40)
  const first = await watcher
  assert.equal(first.ok, true)
  assert.equal(first.text, "Orca最终正文")
  assert.equal(first.reason, "end_turn")
  assert.equal(first.sessionId, "session-a")

  // 已标记 completed 但最终正文稍后才落库，必须在短暂等待窗口内继续轮询。
  const raceBaseline = snapshotOrcaSessions(dbPath)
  const raceWatcher = watchOrcaReply({
    dbPath,
    baseline: raceBaseline,
    text: "等正文",
    timeoutMs: 3000,
    pollMs: 20,
    settleMs: 600,
  })
  setTimeout(() => {
    addUser(20, "user-race", "等正文")
    addTurn(21, "user-race")
  }, 30)
  setTimeout(() => addProse(22, "稍后落库的正文"), 180)
  const race = await raceWatcher
  assert.equal(race.ok, true)
  assert.equal(race.text, "稍后落库的正文")

  // 流式片段先落成 revision 1，随后同一行更新为最终长回复；不能把两个字片段提前返回。
  const streamBaseline = snapshotOrcaSessions(dbPath)
  let streamRowid = 0
  const streamWatcher = watchOrcaReply({
    dbPath,
    baseline: streamBaseline,
    text: "流式正文测试",
    timeoutMs: 4000,
    pollMs: 20,
    settleMs: 250,
  })
  setTimeout(() => {
    addUser(40, "user-stream", "流式正文测试")
  }, 30)
  setTimeout(() => {
    streamRowid = addProse(41, "刚才")
    addTurn(42, "user-stream")
  }, 80)
  setTimeout(() => updateProse(streamRowid, "刚才回复的完整正文已经落盘。"), 180)
  const stream = await streamWatcher
  assert.equal(stream.ok, true)
  assert.equal(stream.text, "刚才回复的完整正文已经落盘。")

  // 新一轮 turn 尚未出现时，不能用上一轮已完成 turn 提前报“没有回复”或串读旧回复。
  const gapBaseline = snapshotOrcaSessions(dbPath)
  const gapWatcher = watchOrcaReply({
    dbPath,
    baseline: gapBaseline,
    text: "等待新回合",
    timeoutMs: 4000,
    pollMs: 20,
    settleMs: 120,
  })
  setTimeout(() => addUser(45, "user-gap", "等待新回合"), 30)
  setTimeout(() => {
    addProse(46, "新回合完整回复")
    addTurn(47, "user-gap")
  }, 400)
  const gap = await gapWatcher
  assert.equal(gap.ok, true)
  assert.equal(gap.text, "新回合完整回复")

  // 没有正式正文的超时错误必须明确，不能把推理或工具文本当回复。
  const emptyBaseline = snapshotOrcaSessions(dbPath)
  const emptyWatcher = watchOrcaReply({
    dbPath,
    baseline: emptyBaseline,
    text: "没有正文",
    timeoutMs: 2000,
    pollMs: 20,
    settleMs: 80,
  })
  setTimeout(() => {
    addUser(30, "user-empty", "没有正文")
    addRow({ sequence: 31, role: "reasoning", body: { blocks: [{ type: "text", text: "内部推理" }] } })
    addTurn(32, "user-empty")
  }, 30)
  const empty = await emptyWatcher
  assert.equal(empty.ok, false)
  assert.match(empty.error, /没有返回文字回复/)
} finally {
  db.close()
  fs.rmSync(tempDir, { recursive: true, force: true })
}

console.log("ORCA_DESKTOP_TESTS_PASS")
