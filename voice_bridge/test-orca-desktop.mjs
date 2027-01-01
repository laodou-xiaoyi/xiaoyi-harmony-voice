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
  addRow({ session, sequence, role: "user", prompt: 1, body: { itemId, blocks: [{ type: "text", text }] } })
}
function addProse(sequence, text, session = "session-a", state = "completed") {
  addRow({ session, sequence, role: "assistant", prose: 1, body: { blocks: [{ type: "text", text }], state } })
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
    addRow({ session: "session-background", sequence: 1, role: "user", prompt: 1, body: { itemId: "bg-user", blocks: [{ type: "text", text: firstText + "（干扰）" }] } })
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
