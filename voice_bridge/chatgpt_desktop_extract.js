// ChatGPT/Codex desktop (Electron) exposes a structured UIA conversation view:
//   Text "你说：" + right-aligned user Text
//   Text "ChatGPT 说：" + assistant Text nodes
//   Button "停止" / "正在执行 N 条命令" while busy
// Timestamps (7:51), tool status buttons and composer chrome are not answers.

const ASSISTANT_MARKER = /^(?:ChatGPT\s*说[:：]|ChatGPT\s+said\s*[:：]?)$/i
const USER_MARKER = /^(?:你说\s*[:：]|You\s+said\s*[:：]?)$/i
const TIME_LINE = /^(?:(?:今天|昨天|星期[一二三四五六日天])\s*)?\d{1,2}[:：]\d{2}$/
const GENERATING_BUTTON = /^(?:停止(?:生成|回答|执行)?|正在(?:思考|生成|回答|执行|调用|读取|查看|检查).*|处理中.*)$/
const STATUS_BUTTON = /^(?:停止(?:生成|回答|执行)?|正在(?:思考|生成|回答|执行|调用|读取|查看|检查).*|处理中.*|执行了.*|用时\s*.*|命令已运行.*|已(?:处理|完成|运行|读取|查看|检查|执行).*|\d+\s*条命令|条命令)$/
const DOC_STOP_LINE = /^(?:复制(?:消息)?|更多操作|添加文件等内容|最新一条回复|调整工作空间窗格大小|用时\s*.*)$/
const DOC_STATUS_LINE = /^(?:正在(?:思考|生成|回答|执行|调用|读取|查看|检查|停止).*|处理中.*|执行了.*|用时\s*.*|命令已运行.*|已(?:处理|完成|运行|读取|查看|检查|执行).*|停止(?:生成|回答|执行)?|条命令)$/

function normalizeComparable(s) {
  return String(s || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim()
}

function normalizeAnchor(s) {
  return normalizeComparable(s).normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "")
}

function finiteRect(e) {
  return e && [e.x, e.y, e.w, e.h].every(Number.isFinite)
}

function intersects(a, b) {
  return finiteRect(a) && finiteRect(b) && a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

function isText(e) {
  return e && e.type === "ControlType.Text" && typeof e.name === "string" && e.name.trim() !== "" && finiteRect(e)
}

function getComposerRect(snapshot) {
  const focused = snapshot && snapshot.focused
  if (focused && finiteRect(focused) && focused.offscreen !== true && /Edit/i.test(String(focused.controlType || ""))) return focused
  const els = snapshot && Array.isArray(snapshot.elements) ? snapshot.elements : []
  return els.filter(e => e && e.type === "ControlType.Edit" && finiteRect(e) && e.offscreen !== true)
    .sort((a, b) => b.y - a.y)[0] || null
}

function inMessageColumn(e, composer) {
  if (!composer) return true
  const pad = Math.max(8, Math.min(24, composer.w * 0.03))
  return e.x >= composer.x - pad && e.x <= composer.x + composer.w + pad
}

export function isChatGptDesktopGenerating(snapshot) {
  if (!snapshot) return false
  const visible = x => x && x.offscreen !== true && x.off !== true
  if ((Array.isArray(snapshot.buttonRects) ? snapshot.buttonRects : []).some(b => visible(b) && GENERATING_BUTTON.test(String(b.name || "").trim()))) return true
  const els = Array.isArray(snapshot.elements) ? snapshot.elements : []
  const composer = getComposerRect(snapshot)
  const nearComposerTop = composer ? composer.y - 140 : Number.POSITIVE_INFINITY
  return els.some(e => {
    if (!visible(e) || !GENERATING_BUTTON.test(String(e.name || "").trim())) return false
    const type = String(e.type || "")
    if (type === "ControlType.Button" || type === "ControlType.StatusBar") return true
    return finiteRect(e) && e.y >= nearComposerTop && (!composer || e.y <= composer.y + composer.h + 40)
  })
}

function readDocUserBlock(lines, start) {
  const parts = []
  for (let i = start + 1; i < lines.length; i++) {
    const t = lines[i].trim()
    if (!t) continue
    if (t === "\uFFFC") continue; if (USER_MARKER.test(t) || ASSISTANT_MARKER.test(t) || TIME_LINE.test(t) || DOC_STOP_LINE.test(t)) break
    parts.push(t)
  }
  return parts.join("\n").trim()
}

function extractDocReply(snapshot, questionText) {
  const raw = typeof snapshot.text === "string" ? snapshot.text : ""
  const lines = raw.replace(/\r\n?/g, "\n").split("\n")
  const q = normalizeAnchor(questionText)
  let chosen = -1
  if (raw && q) for (let i = lines.length - 1; i >= 0; i--) {
    if (!USER_MARKER.test(lines[i].trim())) continue
    const anchor = normalizeAnchor(readDocUserBlock(lines, i))
    if (anchor && (anchor === q || anchor.includes(q) || (q.includes(anchor) && Math.abs(anchor.length - q.length) <= 32))) { chosen = i; break }
  }
  if (chosen < 0) return { ok: false, reason: raw ? "question_not_found" : "no_document_text" }
  const blocks = []; let current = null
  for (let i = chosen + 1; i < lines.length; i++) {
    const t = lines[i].trim(), next = String(lines[i + 1] || "").trim()
    if (USER_MARKER.test(t)) { if (current && current.length) blocks.push(current); break }
    if (ASSISTANT_MARKER.test(t)) { if (current && current.length) blocks.push(current); current = []; continue }
    if (!current || !t || t === "\uFFFC" || TIME_LINE.test(t) || DOC_STATUS_LINE.test(t)) continue
    if (DOC_STOP_LINE.test(t)) { if (current.length) blocks.push(current); current = null; continue }
    if (/^\d+$/.test(t) && /^\d*\s*条命令$/.test(next)) continue
    const c = t.replace(/\s*注释\s*\d+\s*$/u, "").trim(); if (c) current.push(c)
  }
  if (current && current.length) blocks.push(current)
  if (!blocks.length) return { ok: false, reason: "no_new_answer_text" }
  const text = blocks[blocks.length - 1].join("\n").trim(), streamText = blocks.map(b => b.join("\n")).join("\n").trim()
  return streamText ? { ok: true, text, streamText, entryCount: blocks.length, markers: blocks.length, generating: false, source: "document" } : { ok: false, reason: "no_new_answer_text" }
}

export function extractChatGptDesktopReply(snapshot, baseline, questionText, mode = "text") {
  if (!snapshot || snapshot.ok !== true) return { ok: false, reason: "no_snapshot" }
  const generating = isChatGptDesktopGenerating(snapshot)
  if (mode !== "image") {
    const r = extractDocReply(snapshot, questionText)
    return r.ok ? { ...r, text: generating ? r.streamText : r.text, generating } : (generating ? { ok: false, reason: "generating", generating: true } : r)
  } if (generating) return { ok: false, reason: "generating", generating: true }
  if (!Array.isArray(snapshot.elements)) return { ok: false, reason: "no_snapshot" }
  const els = snapshot.elements.filter(e => e && e.offscreen !== true && finiteRect(e))
  const composer = getComposerRect(snapshot)
  const composerTop = composer ? composer.y - 8 : 930
  const allMarkers = els.filter(e => isText(e) && ASSISTANT_MARKER.test(e.name.trim()) && e.y < composerTop).sort((a, b) => a.y - b.y)
  if (!allMarkers.length) return { ok: false, reason: "no_new_answer_text" }
  const baseEls = baseline && Array.isArray(baseline.elements) ? baseline.elements.filter(e => e && e.offscreen !== true && finiteRect(e)) : []
  const baseMarkers = baseEls.filter(e => isText(e) && ASSISTANT_MARKER.test(e.name.trim()))
  const baseRids = new Set(baseMarkers.map(e => e.rid).filter(Boolean))
  const baseMaxY = baseMarkers.length ? Math.max(...baseMarkers.map(e => e.y)) : Number.NEGATIVE_INFINITY
  const fresh = allMarkers.filter(e => e.rid && baseRids.size ? !baseRids.has(e.rid) : (Number.isFinite(baseMaxY) ? e.y > baseMaxY + 2 : true))
  if (!fresh.length) return { ok: false, reason: "no_new_answer_text" }
  const firstMarkerY = fresh[0].y
  const nextUser = els.filter(e => isText(e) && USER_MARKER.test(e.name.trim()) && e.y > firstMarkerY && e.y < composerTop).sort((a, b) => a.y - b.y)[0]
  const endY = nextUser ? Math.min(composerTop, nextUser.y) : composerTop
  const statusRects = (Array.isArray(snapshot.buttonRects) ? snapshot.buttonRects : []).filter(b => b && STATUS_BUTTON.test(String(b.name || "").trim()))
  const nodes = els.filter(e => {
    if (!isText(e) || e.y <= firstMarkerY || e.y >= endY || !inMessageColumn(e, composer) || e.w <= 2 || e.h < 12) return false
    const name = normalizeComparable(e.name)
    if (!name || ASSISTANT_MARKER.test(name) || USER_MARKER.test(name) || TIME_LINE.test(name) || DOC_STATUS_LINE.test(name)) return false
    return !statusRects.some(r => intersects(e, r))
  }).sort((a, b) => (a.y - b.y) || (a.x - b.x) || (b.w * b.h - a.w * a.h))
  const out = []
  for (const e of nodes) {
    const name = String(e.name).trim()
    if (name && !out.some(prior => prior === name || prior.includes(name))) out.push(name)
  }
  const text = out.join("\n").trim()
  return text ? { ok: true, text, entryCount: nodes.length, markers: fresh.length, generating: false } : { ok: false, reason: "no_new_answer_text" }
}
