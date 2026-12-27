// Pure helpers for Qoder CN (Electron / Chromium UIA) reply extraction.
// Qoder has no read-aloud button. We anchor on: a NEW `一轮任务` group (rid not in pre-send baseline, rooted in `消息列表`),
// the same turn's user Text matching the sent question (whitespace/punctuation-normalized), a NEW `Agent 回复` group,
// the `状态：成功，…` Group inside its `回复操作`, absence of busy/stop labels in that turn, and stable polling by caller.
export function normalizeQoderQuestion(s) {
  return String(s || "").normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "")
}
function ridOfParentMap(elements) {
  const m = new Map()
  for (const e of elements) if (e && e.rid) m.set(e.rid, e)
  return m
}
function isInside(e, ancestorRid, byRid) {
  let cur = e, n = 0
  while (cur && n++ < 100) { if (cur.rid === ancestorRid) return true; cur = byRid.get(cur.parentRid); if (cur === undefined) break }
  return false
}
function hasAncestorNamed(e, names, byRid) {
  let cur = e, n = 0
  while (cur && n++ < 100) {
    if (names && names.has(cur.name)) return true
    cur = byRid.get(cur.parentRid); if (cur === undefined) break
  }
  return false
}
function isText(e) { return e && e.type === "ControlType.Text" && typeof e.name === "string" && e.name.trim() !== "" }
export function qoderTurnIsBusy(turnElements) {
  for (const e of turnElements) {
    const n = String(e && e.name || "").trim()
    if (!n) continue
    if (e.type === "ControlType.Button" && /(?:停止|取消生成|停止生成|停止回答)/.test(n)) return n
    if (/(正在思考|正在执行|正在执行中|正在调用|正在生成|思考中|生成中|正在停止)/.test(n)) return n
  }
  return ""
}
export function extractQoderReply(snapshot, baseline, questionText) {
  const snap = snapshot || {}
  const base = baseline || {}
  if (!snap.ok || !Array.isArray(snap.elements)) return { ok: false, reason: "no_snapshot" }
  if (!Array.isArray(base.elements)) return { ok: false, reason: "no_baseline" }
  const els = snap.elements, baseEls = base.elements
  const by = ridOfParentMap(els)
  const baseBy = ridOfParentMap(baseEls)
  const baseTurns = new Set(baseEls.filter(e => e.name === "一轮任务").map(e => e.rid))
  const baseReplies = new Set(baseEls.filter(e => e.name === "Agent 回复").map(e => e.rid))
  const q = normalizeQoderQuestion(questionText)
  const opNames = new Set(["回复操作"])

  // 记录基线下每条旧回复的规范化文本序列。Qoder 有时会把上一条回复重新渲染到
  // 新回合中：若它是新回答的前缀就只剥掉前缀，而不是把所有同文回答永久屏蔽。
  const oldReplySeqs = []
  for (const oldReply of baseEls.filter(e => e.type === "ControlType.Group" && e.name === "Agent 回复" && e.rid)) {
    const oldNodes = baseEls.filter(e => isText(e) && isInside(e, oldReply.rid, baseBy) && !hasAncestorNamed(e, opNames, baseBy))
    const seq = oldNodes.map(e => normalizeQoderQuestion(e.name)).filter(Boolean)
    if (seq.length) oldReplySeqs.push(seq)
  }
  oldReplySeqs.sort((a, b) => b.length - a.length)

  // 先找问题所在的新回合，后面只采信与它关联的回复，绝不全局拿“最新回答”兜底。
  const newTurns = els.filter(e => e.type === "ControlType.Group" && e.name === "一轮任务" && e.rid && !baseTurns.has(e.rid))
  const questionTurn = q ? newTurns.find(turn => {
    const desc = els.filter(e => isInside(e, turn.rid, by))
    return desc.some(e => isText(e) && normalizeQoderQuestion(e.name).includes(q))
  }) : null

  // 1) 收集新的已完成回复候选，并记录是否位于问题回合。
  const replyCandidates = []
  for (const reply of els.filter(e => e.type === "ControlType.Group" && e.name === "Agent 回复" && e.rid && !baseReplies.has(e.rid))) {
    const rdesc = els.filter(e => isInside(e, reply.rid, by))
    const busy = qoderTurnIsBusy(rdesc)
    if (busy) continue
    const status = rdesc.find(e => e.type === "ControlType.Group" && /^状态[：:]\s*成功(?:[，,]|$)/.test(String(e.name || "").trim()))
    if (!status) continue
    let anodes = rdesc.filter(e =>
      isText(e) && !hasAncestorNamed(e, opNames, by) &&
      normalizeQoderQuestion(e.name) !== q)
    let norms = anodes.map(e => normalizeQoderQuestion(e.name)).filter(Boolean)
    if (!norms.length) continue
    const inQuestionTurn = !!(questionTurn && isInside(reply, questionTurn.rid, by))
    const exactOld = oldReplySeqs.some(seq => seq.length === norms.length && seq.every((v, i) => v === norms[i]))
    if (exactOld && q && !inQuestionTurn) continue
    let drop = 0
    for (const seq of oldReplySeqs) {
      if (seq.length < norms.length && seq.every((v, i) => v === norms[i])) { drop = seq.length; break }
    }
    if (drop) { anodes = anodes.slice(drop); norms = norms.slice(drop) }
    const out = []
    for (const e of anodes) { const nm = e.name.trim(); if (!nm) continue; if (out.some(p => p === nm || p.includes(nm))) continue; out.push(nm) }
    const text = out.join("\n").trim()
    if (!text) continue
    replyCandidates.push({ replyRid: reply.rid, text, statusName: status.name, entryCount: anodes.length, inQuestionTurn })
  }

  // 2) 有明确问题回合时，只接受该回合里的回复。
  if (questionTurn) {
    const inTurn = replyCandidates.find(c => c.inQuestionTurn)
    if (inTurn) return { ok: true, text: inTurn.text, turnRid: questionTurn.rid, replyRid: inTurn.replyRid, statusName: inTurn.statusName, entryCount: inTurn.entryCount }
    if (replyCandidates.length) return { ok: false, terminal: true, reason: "reply_turn_ambiguous", turnRid: questionTurn.rid }
    const turnDesc = els.filter(e => isInside(e, questionTurn.rid, by))
    const busy = qoderTurnIsBusy(turnDesc)
    if (busy) return { ok: false, reason: "generating", turnRid: questionTurn.rid, busy }
    return { ok: false, reason: "no_completed_reply_in_turn", turnRid: questionTurn.rid }
  }

  // 3) 文件/图片没有提问文本时，只有“恰好一条”候选才足以安全配对。
  if (!q && replyCandidates.length === 1) {
    const c = replyCandidates[0]
    return { ok: true, text: c.text, replyRid: c.replyRid, statusName: c.statusName, entryCount: c.entryCount, correlation: "single_new_completed_reply" }
  }
  if (replyCandidates.length) return { ok: false, terminal: true, reason: "reply_turn_ambiguous" }
  return { ok: false, reason: "no_new_matching_turn" }
}
