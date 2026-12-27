// Pure helpers for extracting only the current Doubao reply from a UIA snapshot.
// Snapshot.entries: ControlType.Text / ListItem / DataItem with name + rectangles.
// Snapshot.buttonRects: ControlType.Button with name + rectangles.
// Never read clipboard, OCR, account data.

export function normalizeComparable(s) {
  return String(s || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim()
}

export function findQuestionBox(snapshot, questionText) {
  const want = normalizeComparable(questionText)
  if (!want) return null
  const list = (snapshot && Array.isArray(snapshot.entries) ? snapshot.entries : []).filter(e =>
    e && e.type === "ControlType.Text" && e.name && !e.offscreen &&
    normalizeComparable(e.name) === want && Number.isFinite(e.x) && Number.isFinite(e.y) && Number.isFinite(e.w) && Number.isFinite(e.h))
  if (!list.length) return null
  list.sort((a, b) => (b.y + b.h) - (a.y + a.h))
  return list[0]
}

export function isPlausibleReplyText(text, snapshot) {
  let t = String(text || "").replace(/\uFFFC/g, "").trim()
  if (!t) return false
  const lines = t.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
  if (!lines.length) return false
  const chrome = new Set(["免费", "本地运行", "MOU", "技能·插件", "全部允许", "较快", "发消息或创建任务... / 使用技能 @ 添加资料", "Notifications alt+T"])
  const isChromeLine = line => chrome.has(line) ||
    /^(?:今天|昨天|星期[一二三四五六日天])\s*\d{1,2}:\d{2}$/.test(line) ||
    /^(?:正在工作中|正在将文字转为语音|正在思考|正在生成|停止生成|继续生成)$/.test(line) ||
    /^已处理\s*\d+\s*秒$/.test(line)
  if (lines.every(isChromeLine)) return false
  const buttonNames = new Set(((snapshot && snapshot.buttonRects) || []).map(b => String(b && b.name || "").trim()).filter(Boolean))
  if (buttonNames.size && lines.every(line => isChromeLine(line) || buttonNames.has(line))) return false
  return true
}

// The watcher treats an actively generating answer as not ready, even if partial text exists.
export function isDoubaoGenerating(snapshot) {
  if (!snapshot) return false
  if (/(?:正在工作中|正在将文字转为语音)/.test(String(snapshot.text || ""))) return true
  return Array.isArray(snapshot.buttonRects) && snapshot.buttonRects.some(b => /^(?:停止|停止生成|停止回答)$/.test(String(b && b.name || "").trim()))
}

export function extractDoubaoReply(snapshot, questionText, questionRuntimeId) {
  const qs = (snapshot && Array.isArray(snapshot.entries) ? snapshot.entries : [])
  let q = null
  if (questionRuntimeId) {
    q = qs.find(e => e && e.rid === questionRuntimeId && e.type === "ControlType.Text") || null
  }
  if (!q) q = findQuestionBox(snapshot, questionText)
  if (!q) return { ok: false, reason: "question_not_found" }
  const qb = q.y + q.h
  const qcx = q.x + q.w / 2

  // Optional after the answer is complete. Deliberately NOT required: phone uses system TTS, so
  // we must not wait for Doubao's read-aloud button / own voice generation.
  const readAloud = ((snapshot.buttonRects) || [])
    .filter(b => b && b.name === "朗读" && Number.isFinite(b.x) && Number.isFinite(b.y) && b.y >= qb - 2)
    .sort((a, b) => a.y - b.y)[0] || null
  // Composer placeholder is present below the answer throughout and is a stable bottom boundary.
  const composer = qs.filter(e =>
    e && e.type === "ControlType.Text" && !e.offscreen && typeof e.name === "string" &&
    e.name.includes("发消息或创建任务") && Number.isFinite(e.y) && e.y >= qb - 2 &&
    Number.isFinite(e.x) && Number.isFinite(e.w) && Number.isFinite(e.h)
  ).sort((a, b) => a.y - b.y)[0] || null
  let boundaryY = Infinity
  if (readAloud) boundaryY = Math.min(boundaryY, readAloud.y)
  if (composer) boundaryY = Math.min(boundaryY, composer.y)
  if (!Number.isFinite(boundaryY)) return { ok: false, reason: "no_answer_boundary", question: q }
  let leftLimit = NaN
  if (readAloud) leftLimit = readAloud.x - 80
  if (!Number.isFinite(leftLimit) && composer) leftLimit = composer.x - 20
  if (!Number.isFinite(leftLimit)) return { ok: false, reason: "no_answer_boundary", question: q }

  let nodes = qs.filter(e => {
    if (!e || e.offscreen || !e.name) return false
    if (!(e.type === "ControlType.Text" || e.type === "ControlType.ListItem" || e.type === "ControlType.DataItem")) return false
    if (![e.x, e.y, e.w, e.h].every(Number.isFinite)) return false
    const name = String(e.name).trim()
    if (!name) return false
    if (e.y < qb - 2 || e.y >= boundaryY) return false
    if (e.x < leftLimit) return false
    if (e.x + e.w / 2 >= qcx) return false
    if (/^(?:今天|昨天|星期[一二三四五六日天])\s*\d{1,2}:\d{2}$/.test(name)) return false
    if (/^(?:免费|正在工作中|正在将文字转为语音|正在思考|正在生成|已处理\s*\d+\s*秒)$/.test(name)) return false
    return true
  })
  nodes.sort((a, b) => (a.y - b.y) || (a.x - b.x) || (b.name.length - a.name.length))
  const out = []
  for (const n of nodes) {
    const name = String(n.name).trim()
    if (!name) continue
    if (out.some(prior => prior.includes(name))) continue
    out.push(name)
  }
  let text = out.join("\n").replace(/\uFFFC/g, "").trim()
  if (!text) return { ok: false, reason: "no_answer_text", question: q, readAloud, composer }
  if (!isPlausibleReplyText(text, snapshot)) return { ok: false, reason: "chrome_or_implausible", question: q, readAloud, composer }

  return { ok: true, text, question: q, readAloud, composer, entryCount: nodes.length }
}


// ---------------------------------------------------------------------------
// Doubao image-send reply detection.
// After an image (no text question) is verified in the composer UIA, we store
// that snapshot as baseline, press Enter once, and only accept a NEW assistant
// answer: new runtime-id entries (and not existing baseline names), left
// column, above composer, plus a NEW read-aloud button for that answer, no
// generating/pending markers, and stable across polls. Old answers cannot be
// returned just because their unchanged text is still on screen.
// ---------------------------------------------------------------------------
export function findNewDoubaoComposerImages(before, after) {
  if (!after || !Array.isArray(after.images)) return []
  const b = (before && Array.isArray(before.images)) ? before.images : []
  const br = new Set(b.map(i => i && i.rid).filter(Boolean))
  const bk = new Set(b.map(i => i && (String(i.name || "") + "|" + i.x + "," + i.y + "," + i.w + "," + i.h)))
  const entries = Array.isArray(after.entries) ? after.entries : []
  const composer = entries.filter(e => e && e.type === "ControlType.Text" && typeof e.name === "string" && e.name.includes("发消息或创建任务") && !e.offscreen).sort((a, z) => a.y - z.y)[0] || null
  if (!composer) return []
  const maxY = composer.y
  return after.images.filter(i => {
    if (!i || !i.name || !/\.(?:png|jpe?g|webp|gif|bmp)$/i.test(String(i.name))) return false
    if (i.rid && br.has(i.rid)) return false
    if (bk.has(String(i.name || "") + "|" + i.x + "," + i.y + "," + i.w + "," + i.h)) return false
    if (!(i.x >= 0 && i.y >= 0 && i.w > 0 && i.h > 0 && i.offscreen !== true)) return false
    if (i.y >= maxY || i.y + i.h <= maxY - 260) return false
    if (i.x < composer.x - 40 || i.x > composer.x + composer.w) return false
    return true
  })
}

// File-attachment card verification for the Doubao file path (after CF_HDROP Ctrl+V).
// Real UIA evidence observed on 2026-12-20: the new card is a ControlType.Text
// with the exact filename at x=716/y=751 above the composer placeholder
// (y=814), a small Text with the extension below it, and a new "发送" button.
// Requires the new filename node by a NEW runtime-id in the composer area (so
// same-name history text cannot satisfy it), its new extension node right
// below, and the newly appearing send button. No screenshot-only acceptance.
export function findNewDoubaoComposerFile(before, after, expectedName) {
  if (!after || !Array.isArray(after.entries) || !expectedName) return []
  const want = normalizeComparable(expectedName)
  if (!want) return []
  const b = before || {}
  const baseRids = new Set((Array.isArray(b.entries) ? b.entries : []).map(e => e && e.rid).filter(Boolean))
  const entries = after.entries
  const composer = entries.filter(e => e && e.type === "ControlType.Text" && typeof e.name === "string" && e.name.includes("发消息或创建任务") && !e.offscreen).sort((a, z) => a.y - z.y)[0] || null
  if (!composer) return []
  const sendAfter = ((after.buttonRects) || []).filter(x => x && x.name === "发送")
  const sendBefore = new Set(((b.buttonRects) || []).filter(x => x && x.name === "发送").map(x => x.rid || (x.x + "," + x.y + "," + x.w + "," + x.h)))
  const newSend = sendAfter.filter(x => x.rid ? !sendBefore.has(x.rid) : !sendBefore.has(x.x + "," + x.y + "," + x.w + "," + x.h))
  if (!newSend.length) return []
  const dot = want.lastIndexOf(".")
  const ext = dot > 0 ? want.slice(dot + 1).trim().toLowerCase() : ""
  const cards = entries.filter(e => {
    if (!e || e.type !== "ControlType.Text" || typeof e.name !== "string") return false
    if (e.offscreen || !Number.isFinite(e.x) || !Number.isFinite(e.y) || !Number.isFinite(e.w) || !Number.isFinite(e.h)) return false
    if (normalizeComparable(e.name) !== want) return false
    if (e.rid && baseRids.has(e.rid)) return false
    if (e.x < composer.x - 40 || e.x > composer.x + composer.w) return false
    if (e.y >= composer.y || e.y < composer.y - 240) return false
    return true
  })
  if (!cards.length) return []
  const matched = cards.filter(card => {
    if (ext) {
      const en = entries.find(e => e && e.type === "ControlType.Text" && typeof e.name === "string" &&
        e.name.trim().toLowerCase() === ext && !e.offscreen && e.rid && !baseRids.has(e.rid) &&
        e.x === card.x && e.y >= card.y && e.y <= card.y + 36 && e.y < composer.y)
      if (!en) return false
    }
    return true
  })
  return matched
}

export function extractDoubaoImageReply(snapshot, baseline) {
  const snap = snapshot || {}
  if (isDoubaoGenerating(snap)) return { ok: false, reason: "generating" }
  const entries = Array.isArray(snap.entries) ? snap.entries : []
  const baseEntries = baseline && Array.isArray(baseline.entries) ? baseline.entries : []
  const baseRids = new Set(baseEntries.map(e => e && e.rid).filter(Boolean))
  const baseNames = new Set(baseEntries.map(e => normalizeComparable(e && e.name)).filter(Boolean))
  const baseButtonRids = new Set((baseline && Array.isArray(baseline.buttonRects) ? baseline.buttonRects : []).map(b => b && b.rid).filter(Boolean))
  const composer = entries.filter(e => e && e.type === "ControlType.Text" && typeof e.name === "string" && e.name.includes("发消息或创建任务") && !e.offscreen).sort((a, b) => a.y - b.y)[0] || null
  if (!composer) return { ok: false, reason: "no_composer_boundary" }

  const newReadAlouds = ((snap.buttonRects) || []).filter(b => b && b.name === "朗读" && b.rid && !baseButtonRids.has(b.rid) && Number.isFinite(b.x) && Number.isFinite(b.y)).sort((a, b) => b.y - a.y)
  if (!newReadAlouds.length) return { ok: false, reason: "no_new_read_aloud" }
  const readAloud = newReadAlouds[0]
  const leftLimit = readAloud.x - 80
  const leftMax = readAloud.x + 200

  let nodes = entries.filter(e => {
    if (!e || !e.name) return false
    if (!(e.type === "ControlType.Text" || e.type === "ControlType.ListItem" || e.type === "ControlType.DataItem")) return false
    if (![e.x, e.y, e.w, e.h].every(Number.isFinite)) return false
    const name = normalizeComparable(e.name)
    if (!name) return false
    if (e.rid && baseRids.has(e.rid)) return false
    if (baseNames.has(name)) return false
    if (e.y < 0 || e.y >= readAloud.y + 2) return false
    if (e.x < leftLimit || e.x > leftMax) return false
    if (typeof e.name === "string" && e.name.includes("发消息或创建任务")) return false
    if (/^(?:今天|昨天|星期[一二三四五六日天])\s*\d{1,2}:\d{2}$/.test(name)) return false
    if (/^(?:免费|正在工作中|正在将文字转为语音|正在思考|正在生成|继续生成|停止生成|已处理\s*\d+\s*秒|共用时\s*\d+\s*秒)$/.test(name)) return false
    return true
  })
  // Keep the UIA tree order for these image-answer nodes: for inline rich-text
  // replies (e.g. "这张图是" + bold "近乎全黑的画面" + "，只有…") geometry
  // sorting ties at the same y and can put the tail first. The document text
  // below has the authoritative reading order and bullet formatting.
  const out = []
  for (const n of nodes) {
    const name = String(n.name).trim()
    if (!name) continue
    if (out.some(prior => prior.includes(name))) continue
    out.push(name)
  }
  let text = out.join("\n").replace(/\uFFFC/g, "").trim()
  try {
    const raw = String(snap.text || "")
    if (out.length) {
      const start = raw.lastIndexOf(out[0])
      if (start >= 0) {
        let pos = start
        let end = start
        let matched = true
        for (const nm of out) {
          const ni = raw.indexOf(nm, pos)
          if (ni < 0) { matched = false; break }
          pos = ni + nm.length
          end = pos
        }
        if (matched) text = raw.slice(start, end).replace(/\uFFFC/g, "").trim()
      }
    }
  } catch {}
  if (!text) return { ok: false, reason: "no_new_answer_text", readAloud, composer }
  if (!isPlausibleReplyText(text, snap)) return { ok: false, reason: "chrome_or_implausible", readAloud, composer }
  return { ok: true, text, readAloud, composer, entryCount: nodes.length }
}
