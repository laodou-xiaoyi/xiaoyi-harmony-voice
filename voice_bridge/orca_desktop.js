import fs from "node:fs"
import path from "node:path"
import os from "node:os"
import { DatabaseSync } from "node:sqlite"
export const resolveOrcaSessionDb = (cfg = {}, env = process.env, home = os.homedir()) => String(cfg.orcaSessionDb || env.XIAOYI_ORCA_SESSION_DB || "").trim() || path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), "orca", "agent-session-domain.db")
const norm = s => String(s ?? "").replace(/\r\n?/g, "\n").trim()
const anchor = s => norm(s).normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "")
const parsePayload = raw => { try { const o = JSON.parse(String(raw || "{}")); return o && typeof o === "object" ? o : {} } catch { return {} } }
const parseBody = raw => { const p = parsePayload(raw); return p.body && typeof p.body === "object" ? p.body : {} }
const blocksText = b => norm((Array.isArray(b.blocks) ? b.blocks : []).filter(x => x && x.type === "text" && typeof x.text === "string").map(x => x.text).join("\n"))
function query(dbPath, sql, ...args) { const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 2000 }); try { return db.prepare(sql).all(...args) } finally { db.close() } }
export const snapshotOrcaSessions = dbPath => { if (!dbPath || !fs.existsSync(dbPath)) return null; try { return { cutoff: Number(query(dbPath, "select coalesce(max(rowid),0) n from journal_items")[0]?.n) || 0, at: Date.now() } } catch { return null } }
export async function watchOrcaReply({ dbPath, baseline, text, job = null, closed = () => false, timeoutMs = 420000, pollMs = 300, matchAnyUser = false, settleMs = 600, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  if (!dbPath || !fs.existsSync(dbPath)) return { ok: false, error: "未找到 Orca 会话数据库。" }
  const cutoff = Number(baseline && baseline.cutoff) || 0
  if (!cutoff) return { ok: false, error: "未拿到 Orca 会话基线，未开始读取回复。" }
  const expectedNorm = norm(text), expectedAnchor = anchor(text), deadline = Date.now() + timeoutMs
  let lastKey = "", doneAt = 0, lastFp = "", stableAt = 0
  while (!closed() && (!job || job.state === "pending")) {
    try {
      const rows = query(dbPath, "select session_id, sequence, payload_json from journal_items where rowid>? and kind='message' and message_role='user' and prompt=1 order by rowid asc limit 32", cutoff)
      const list = rows.map(r => { const p = parsePayload(r.payload_json), b = p.body && typeof p.body === "object" ? p.body : {}; return { sessionId: r.session_id, seq: Number(r.sequence) || 0, itemId: String(p.itemId || b.itemId || ""), body: blocksText(b) } })
      const hit = matchAnyUser ? list[0] : (list.find(c => expectedNorm && norm(c.body) === expectedNorm) || list.find(c => expectedAnchor && anchor(c.body) === expectedAnchor) || list.find(c => expectedAnchor && anchor(c.body).includes(expectedAnchor)))
      if (hit) {
        const key = hit.sessionId + ":" + (hit.itemId || hit.seq); if (key !== lastKey) { lastKey = key; doneAt = 0; lastFp = ""; stableAt = 0 }
        let done = null
        for (const t of query(dbPath, "select rowid, payload_json from journal_items where session_id=? and kind='turn' order by sequence desc limit 24", hit.sessionId)) {
          const b = parseBody(t.payload_json)
          if ((hit.itemId ? String(b.userItemId || "") === hit.itemId : Number(t.sequence) > hit.seq) && String(b.state || "") === "completed") { done = { body: b, fp: String(t.rowid) + ":" + String(t.payload_json) }; break }
        }
        if (done) {
          const next = query(dbPath, "select min(sequence) seq from journal_items where session_id=? and sequence>? and message_role='user' and prompt=1", hit.sessionId, hit.seq)[0]
          const end = next && next.seq ? Number(next.seq) : 2147483647
          let reply = "", replyFp = ""
          for (const m of query(dbPath, "select rowid, payload_json from journal_items where session_id=? and sequence>? and sequence<? and kind='message' and message_role='assistant' and assistant_prose=1 order by sequence asc", hit.sessionId, hit.seq, end)) {
            const b = parseBody(m.payload_json), t = blocksText(b)
            if (String(b.state || "completed") === "completed" && t) { reply = t; replyFp = String(m.rowid) + ":" + String(m.payload_json) }
          }
          if (reply) {
            const fp = done.fp + "|" + replyFp
            if (fp !== lastFp) { lastFp = fp; stableAt = Date.now() }
            if (Date.now() - stableAt >= settleMs) return { ok: true, text: reply, reason: "end_turn", sessionId: hit.sessionId }
          } else {
            lastFp = ""; stableAt = 0
            if (!doneAt) doneAt = Date.now()
            if (Date.now() - doneAt >= settleMs) return { ok: false, error: String(done.body.outcome || "success") === "success" ? "Orca 这一轮没有返回文字回复。" : "Orca 这一轮未成功完成（" + String(done.body.outcome || "error") + "）。" }
          }
        }
      }
    } catch {}
    if (Date.now() >= deadline) break
    await sleep(pollMs)
  }
  if (closed()) return { ok: false, closed: true, error: "语音桥已关闭。" }
  return { ok: false, timeout: true, error: "等Orca回复超时（" + Math.max(1, Math.round(timeoutMs / 60000)) + "分钟），请到电脑查看。" }
}
