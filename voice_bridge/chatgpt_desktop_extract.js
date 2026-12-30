// ChatGPT/Codex desktop (Electron) exposes a structured UIA conversation view:
//   Text "你说：" + right-aligned user Text
//   Text "ChatGPT 说：" + assistant Text nodes
//   Button "停止" / "正在执行 N 条命令" while busy
// Timestamps (7:51), tool status buttons and composer chrome are not answers.

const ASSISTANT_MARKER = /^(?:ChatGPT\s*说[:：]|ChatGPT\s+said\s*[:：]?)$/i
const USER_MARKER = /^(?:你说\s*[:：]|You\s+said\s*[:：]?)$/i
const TIME_LINE = /^(?:(?:今天|昨天|星期[一二三四五六日天])\s*)?\d{1,2}[:：]\d{2}$/
const STATUS_TEXT = /^(?:正在(?:思考|生成|回答|执行|调用|停止).*|处理中.*|执行了.*|用时\s*.*|已处理.*|已完成.*)$/
const GENERATING_BUTTON = /^(?:停止(?:生成|回答|执行)?|正在(?:思考|生成|回答|执行|调用).*|处理中.*)$/
const STATUS_BUTTON = /^(?:正在(?:思考|生成|回答|执行|调用)|执行了|用时|已处理|已完成).*$/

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

function isRightSide(e, composer) {
  if (!composer) return true
  return e.x >= composer.x + composer.w * 0.25
}

function inMessageColumn(e, composer) {
  if (!composer) return true
  const left = composer.x - composer.w * 0.25
  const right = composer.x + composer.w * 1.25
  return e.x >= left && e.x <= right
}

export function isChatGptDesktopGenerating(snapshot) {
  if (!snapshot) return false
  const buttons = Array.isArray(snapshot.buttonRects) ? snapshot.buttonRects : []
  if (buttons.some(b => b && GENERATING_BUTTON.test(String(b.name || "").trim()))) return true
  const els = Array.isArray(snapshot.elements) ? snapshot.elements : []
  const composer = getComposerRect(snapshot)
  const nearComposerTop = composer ? composer.y - 140 : Number.POSITIVE_INFINITY
  return els.some(e => {
    if (!e || e.offscreen === true || !GENERATING_BUTTON.test(String(e.name || "").trim())) return false
    const type = String(e.type || "")
    if (type === "ControlType.Button" || type === "ControlType.StatusBar") return true
    if (!finiteRect(e)) return false
    return e.y >= nearComposerTop && (!composer || e.y <= composer.y + composer.h + 40)
  })
}

export function findChatGptQuestion(snapshot, questionText) {
  const q = normalizeAnchor(questionText)
  if (!q) return null
  const els = Array.isArray(snapshot.elements) ? snapshot.elements : []
  const composer = getComposerRect(snapshot)
  const texts = els.filter(e => isText(e) && e.offscreen !== true && e.w > 8 && e.h >= 12)
  const exactAll = texts.filter(e => normalizeAnchor(e.name) === q)
  const exactRight = exactAll.filter(e => isRightSide(e, composer))
  const exact = exactRight.length ? exactRight : exactAll
  const fuzzyAll = texts.filter(e => {
    const n = normalizeAnchor(e.name)
    return n && (n.includes(q) || q.includes(n)) && Math.abs(n.length - q.length) <= 24
  })
  const fuzzyRight = fuzzyAll.filter(e => isRightSide(e, composer))
  const candidates = exact.length ? exact : (fuzzyRight.length ? fuzzyRight : fuzzyAll)
  return candidates.sort((a, b) => (b.y + b.h) - (a.y + a.h))[0] || null
}

export function extractChatGptDesktopReply(snapshot, baseline, questionText, mode = "text") {
  if (!snapshot || snapshot.ok !== true || !Array.isArray(snapshot.elements)) return { ok: false, reason: "no_snapshot" }
  if (isChatGptDesktopGenerating(snapshot)) return { ok: false, reason: "generating", generating: true }
  const els = snapshot.elements.filter(e => e && e.offscreen !== true && finiteRect(e))
  const composer = getComposerRect(snapshot)
  const composerTop = composer ? composer.y - 8 : 930
  let firstMarkerY = null
  let markerCount = 0
  if (mode === "image") {
    const allMarkers = els.filter(e => isText(e) && ASSISTANT_MARKER.test(e.name.trim()) && e.y < composerTop)
      .sort((a, b) => a.y - b.y)
    if (!allMarkers.length) return { ok: false, reason: "no_new_answer_text" }
    const baseEls = baseline && Array.isArray(baseline.elements) ? baseline.elements.filter(e => e && e.offscreen !== true && finiteRect(e)) : []
    const baseMarkers = baseEls.filter(e => isText(e) && ASSISTANT_MARKER.test(e.name.trim()))
    const baseRids = new Set(baseMarkers.map(e => e.rid).filter(Boolean))
    const baseMaxY = baseMarkers.length ? Math.max(...baseMarkers.map(e => e.y)) : Number.NEGATIVE_INFINITY
    const fresh = allMarkers.filter(e => {
      if (e.rid && baseRids.size) return !baseRids.has(e.rid)
      return Number.isFinite(baseMaxY) ? e.y > baseMaxY + 2 : true
    })
    if (!fresh.length) return { ok: false, reason: "no_new_answer_text" }
    firstMarkerY = fresh[0].y
    markerCount = fresh.length
  } else {
    const q = findChatGptQuestion(snapshot, questionText)
    if (!q) return { ok: false, reason: "question_not_found" }
    const qBottom = q.y + q.h
    const markers = els.filter(e => isText(e) && ASSISTANT_MARKER.test(e.name.trim()) && e.y >= qBottom - 2 && e.y < composerTop)
      .sort((a, b) => a.y - b.y)
    if (!markers.length) return { ok: false, reason: "no_new_answer_text" }
    firstMarkerY = markers[0].y
    markerCount = markers.length
  }
  const statusRects = (Array.isArray(snapshot.buttonRects) ? snapshot.buttonRects : []).filter(b => b && STATUS_BUTTON.test(String(b.name || "").trim()))
  const nextUserMarker = els.filter(e => isText(e) && USER_MARKER.test(e.name.trim()) && e.y > firstMarkerY && e.y < composerTop)
    .sort((a, b) => a.y - b.y)[0] || null
  const endY = nextUserMarker ? Math.min(composerTop, nextUserMarker.y) : composerTop
  const nodes = els.filter(e => {
    if (!isText(e) || e.y <= firstMarkerY || e.y >= endY) return false
    if (!inMessageColumn(e, composer) || e.w <= 2 || e.h < 12) return false
    const name = normalizeComparable(e.name)
    if (!name || ASSISTANT_MARKER.test(name) || USER_MARKER.test(name) || TIME_LINE.test(name) || STATUS_TEXT.test(name)) return false
    if (statusRects.some(r => intersects(e, r))) return false
    if (questionText && isRightSide(e, composer) && normalizeAnchor(name) === normalizeAnchor(questionText)) return false
    return true
  }).sort((a, b) => (a.y - b.y) || (a.x - b.x) || (b.w * b.h - a.w * a.h))
  const out = []
  for (const e of nodes) {
    const name = String(e.name).trim()
    if (!name) continue
    if (out.some(prior => prior === name || prior.includes(name))) continue
    out.push(name)
  }
  const text = out.join("\n").trim()
  if (!text) return { ok: false, reason: "no_new_answer_text" }
  return { ok: true, text, entryCount: nodes.length, markers: markerCount, generating: false }
}
