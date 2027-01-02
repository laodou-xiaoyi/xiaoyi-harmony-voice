// 通用回复引擎：把"回复提取"从各家 UI 文案硬编码里解放出来。
// - baseline-diff：发送前基线快照 → 只认新出现的文本节点 → 排除用户自己的提问回显 →
//   按 profile 的忽略/生成中规则过滤 → 连续 N 轮稳定即完成。任何新 AI 只配 profile，不改代码。
// - doubao / qoder：保留已验证的旧提取器，作为 profile 声明的策略继续使用（不回归）。
import { extractDoubaoReply, extractDoubaoImageReply, isDoubaoGenerating, isPlausibleReplyText } from "./doubao_reply_extract.js"
import { extractQoderReply } from "./qoder_reply_extract.js"
import { extractChatGptDesktopReply } from "./chatgpt_desktop_extract.js"
import { mergeSpeechSegments } from "./stream/speech_segments.mjs"

export function normalizeComparable(s) {
  return String(s || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim()
}

function textLike(e) {
  return e && (e.type === "ControlType.Text" || e.type === "ControlType.ListItem" || e.type === "ControlType.DataItem") &&
    typeof e.name === "string" && e.name.trim() !== ""
}

// 通用"正在生成"检测：profile 里配置的文案/按钮名，命中即认为答案还没稳定。
export function isSnapshotGenerating(snap, profile) {
  const reply = profile && profile.reply
  if (!reply || !snap) return false
  if (reply.generatingRegex) {
    if (reply.generatingRegex.test(String(snap.text || ""))) return true
    if (Array.isArray(snap.entries) && snap.entries.some(e => e && typeof e.name === "string" && reply.generatingRegex.test(e.name.trim()))) return true
  }
  if (reply.generatingButtonRegex && Array.isArray(snap.buttonRects)) {
    if (snap.buttonRects.some(b => b && typeof b.name === "string" && reply.generatingButtonRegex.test(b.name.trim()))) return true
  }
  return false
}

// 通用提取：基线差分。只接受"发送前不存在、现在出现"的文本节点。
export function extractBaselineDiffReply(snapshot, baseline, { questionText, profile } = {}) {
  const els = snapshot && Array.isArray(snapshot.elements) ? snapshot.elements : []
  const baseEls = baseline && Array.isArray(baseline.elements) ? baseline.elements : []
  if (!els.length) return { ok: false, reason: "no_snapshot" }
  if (!baseEls.length) return { ok: false, reason: "no_baseline" }
  const baseRids = new Set(baseEls.map(e => e && e.rid).filter(Boolean))
  const q = normalizeComparable(questionText)
  const reply = profile && profile.reply
  const prefix = reply && reply.questionPrefixRegex
  const ignore = reply && reply.ignoreLineRegex
  const eligible = els.filter(e => textLike(e) && e.off !== true && e.offscreen !== true && normalizeComparable(e.name))
  const baseEligible = baseEls.filter(e => textLike(e) && normalizeComparable(e.name))
  const stats = new Map()
  for (const e of baseEligible) {
    const name = normalizeComparable(e.name)
    const s = stats.get(name) || { base: 0, survivingOld: 0, newNodes: [] }
    s.base++
    stats.set(name, s)
  }
  for (const e of eligible) {
    const name = normalizeComparable(e.name)
    const s = stats.get(name) || { base: 0, survivingOld: 0, newNodes: [] }
    if (e.rid && baseRids.has(e.rid)) s.survivingOld++
    else s.newNodes.push(e)
    stats.set(name, s)
  }
  // 老节点仍在时，同名的新节点是真正的重复回答；老节点被替换时，只放行
  // 超过“缺失老节点数”的额外出现，避免把 UIA 重渲染的旧内容当成新回答。
  const allowance = new Map()
  for (const [name, s] of stats) allowance.set(name, Math.max(0, s.newNodes.length - Math.max(0, s.base - s.survivingOld)))
  const nodes = []
  for (const e of eligible) {
    const name = normalizeComparable(e.name)
    if (e.rid && baseRids.has(e.rid)) continue
    const left = allowance.get(name) || 0
    if (left <= 0) continue
    allowance.set(name, left - 1)
    if (q) {
      const stripped = prefix ? name.replace(prefix, "").trim() : name
      if (stripped === q) continue
    }
    if (ignore && ignore.test(name)) continue
    nodes.push(e)
  }
  const out = []
  for (const n of nodes) {
    const name = String(n.name).trim()
    if (!name) continue
    if (out.some(prior => prior.includes(name) || name.includes(prior))) continue
    out.push(name)
  }
  const text = out.join("\n").replace(/\uFFFC/g, "").trim()
  if (!text) return { ok: false, reason: "no_new_answer_text", entryCount: nodes.length }
  return { ok: true, text, entryCount: nodes.length, generating: isSnapshotGenerating(snapshot, profile) }
}

function normalizeAnchor(s) {
  return String(s || "").normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "")
}

function findDoubaoQuestionAnchor(snapshot, baseline, profile, questionText) {
  const q = normalizeAnchor(questionText)
  if (!q || !snapshot || !Array.isArray(snapshot.elements)) return null
  const baseRids = new Set((baseline && Array.isArray(baseline.elements) ? baseline.elements : []).map(e => e && e.rid).filter(Boolean))
  const prefix = profile && profile.reply && profile.reply.questionPrefixRegex
  const texts = snapshot.elements.filter(e =>
    e && e.type === "ControlType.Text" && typeof e.name === "string" && e.name.trim() &&
    e.off !== true && e.offscreen !== true && !(e.rid && baseRids.has(e.rid)))
  for (const e of texts) {
    const name = normalizeComparable(e.name)
    const stripped = prefix ? name.replace(prefix, "").trim() : name
    if (normalizeAnchor(stripped) === q) return e
  }
  const fuzzy = texts.filter(e => {
    const name = normalizeComparable(e.name)
    const stripped = prefix ? name.replace(prefix, "").trim() : name
    const n = normalizeAnchor(stripped)
    return n && (n.includes(q) || q.includes(n)) && Math.abs(n.length - q.length) <= 20
  }).sort((a, b) => (Number(b.y) || 0) - (Number(a.y) || 0))
  return fuzzy[0] || null
}

// 统一入口：按 profile.reply.strategy 分发。返回 {ok, text?, reason?, entryCount?, generating}。
export function extractReply(snapshot, baseline, { profile, questionText, mode } = {}) {
  const strategy = profile && profile.reply ? profile.reply.strategy : "baseline-diff"
  if (strategy === "doubao") {
    if (mode === "image") {
      const r = extractDoubaoImageReply(snapshot, baseline)
      return { ok: r.ok, text: r.text, reason: r.reason, entryCount: r.entryCount, generating: !r.ok && r.reason === "generating" }
    }
    let r = extractDoubaoReply(snapshot, questionText)
    if (!r.ok && r.reason === "question_not_found") {
      const anchor = findDoubaoQuestionAnchor(snapshot, baseline, profile, questionText)
      if (anchor && anchor.rid) r = extractDoubaoReply(snapshot, "", anchor.rid)
    }
    if (!r.ok) return { ok: false, reason: r.reason, generating: false }
    const generating = isDoubaoGenerating(snapshot) || !isPlausibleReplyText(r.text, snapshot)
    return { ok: true, text: r.text, entryCount: r.entryCount, generating }
  }
  if (strategy === "qoder") {
    const r = extractQoderReply(snapshot, baseline, questionText)
    return { ok: r.ok, text: r.text, reason: r.reason, entryCount: r.entryCount, terminal: r.terminal === true, generating: !r.ok && r.reason === "generating" }
  }
  if (strategy === "chatgpt-desktop") {
    const r = extractChatGptDesktopReply(snapshot, baseline, questionText, mode)
    return { ok: r.ok, text: r.text, streamText: r.streamText, reason: r.reason, entryCount: r.entryCount, generating: r.generating === true }
  }
  return extractBaselineDiffReply(snapshot, baseline, { questionText, profile })
}

export function doubaoFocusedSnapshotOk(snap) {
  const f = snap && snap.focused
  return !!(f && f.enabled === true && f.hasKeyboardFocus === true && f.keyboardFocusable === true && f.offscreen === false &&
    f.textPattern === true && f.textReadOnly === false && typeof f.className === "string" &&
    f.className.includes("tiptap") && f.className.includes("ProseMirror"))
}

// 通用轮询循环：策略无关。稳定性判定、超时、partial 更新都在这一个循环里。
export async function watchUiaReply({ job, profile, uia, baseline, questionText, mode = "text", timeoutMs, closed = () => false, log = () => {}, sleep = (ms) => new Promise(r => setTimeout(r, ms)) }) {
  const reply = profile && profile.reply ? profile.reply : {}
  const pollMs = reply.pollMs ?? 300
  const stablePolls = reply.stablePolls ?? 3
  const limitMs = Number.isFinite(timeoutMs) ? timeoutMs : (reply.timeoutMs ?? 420000)
  let deadline = Date.now() + limitMs
  const name = profile && profile.name ? profile.name : "AI"
  const hasHwnd = !!(baseline && Number.isFinite(baseline.hwnd) && baseline.hwnd > 0)
  const titleContains = !hasHwnd && profile && profile.match && profile.match.titleContains ? profile.match.titleContains : []
  const focusGuard = reply.focusGuard === true || (mode === "image" && reply.strategy === "doubao")
  let last = ""
  let stable = 0
  let firstAnswerSeenAt = 0
  let firstAcceptedCandidateAt = 0

  async function takeSnapshot() {
    if (hasHwnd) return uia.snapshot({ hwnd: baseline.hwnd })
    if (titleContains.length) return uia.snapshot({ titleContains })
    return uia.snapshot({})
  }

  try {
    while (!closed() && job.state === "pending" && Date.now() < deadline) {
      const cycleStarted = Date.now()
      let snap = null
      try { snap = await takeSnapshot() } catch (err) { snap = null }
      if (job.state !== "pending") return
      let accept = !!snap && snap.ok === true
      if (accept && hasHwnd && snap.hwnd !== baseline.hwnd) accept = false
      if (accept && focusGuard) accept = doubaoFocusedSnapshotOk(snap)
      if (!accept) {
        last = ""
        stable = 0
        if (focusGuard) job.partial = ""
      } else {
        const parsed = extractReply(snap, baseline, { profile, questionText, mode })
        if (parsed.terminal) {
          const detail = parsed.reason === "reply_turn_ambiguous"
            ? "找不到与本次提问可靠对应的回复，已拒绝拿其他会话/系统消息的回答冒充。"
            : "无法可靠确定这条回复属于本次请求。"
          failJob(job, name + "回复无法配对：" + detail, false)
          log("[xiaoyi-voice-bridge] reply rejected requestId=" + job.requestId + " target=" + (profile && profile.id) + " reason=" + parsed.reason)
          return
        }
        const streamText = parsed.streamText || parsed.text || ""
        if (parsed.generating) {
          deadline = Date.now() + limitMs; job.progressAt = Date.now()
          if (parsed.ok && streamText) { if (!firstAnswerSeenAt) firstAnswerSeenAt = Date.now(); job.partial = streamText; job.speechSegments = mergeSpeechSegments(job.speechSegments || [], streamText, false) }
          last = ""; stable = 0
        } else if (parsed.ok && parsed.text) {
          if (!firstAnswerSeenAt) firstAnswerSeenAt = Date.now()
          if (parsed.text === last) {
            stable++
            if (stable >= stablePolls) {
              const doneAt = Date.now()
              job.state = "done"
              job.reply = parsed.text; job.speechSegments = mergeSpeechSegments(mergeSpeechSegments(job.speechSegments || [], parsed.streamText || parsed.text, false), parsed.text, true)
              job.reason = (profile && profile.id ? profile.id : "uia") + (mode === "image" ? "_image_uia" : "_uia")
              job.finishedAt = doneAt
              job.timing = {
                firstAnswerSeenMs: firstAnswerSeenAt ? firstAnswerSeenAt - (job.watchStartedAt ?? job.startedAt) : null,
                firstAcceptedCandidateMs: firstAcceptedCandidateAt ? firstAcceptedCandidateAt - (job.watchStartedAt ?? job.startedAt) : null,
                doneMs: doneAt - (job.watchStartedAt ?? job.startedAt),
                stablePolls,
                pollSleepMs: pollMs,
              }
              log("[xiaoyi-voice-bridge] reply done requestId=" + job.requestId + " target=" + (profile && profile.id) + " chars=" + parsed.text.length + " ms=" + job.timing.doneMs + " stablePolls=" + stable)
              return
            }
          } else {
            last = parsed.text
            stable = 1
            job.partial = streamText || parsed.text; job.speechSegments = mergeSpeechSegments(job.speechSegments || [], streamText || parsed.text, false); job.progressAt = Date.now(); deadline = Date.now() + limitMs
            if (!firstAcceptedCandidateAt) firstAcceptedCandidateAt = Date.now()
            log("[xiaoyi-voice-bridge] reply candidate requestId=" + job.requestId + " target=" + (profile && profile.id) + " chars=" + parsed.text.length + " entries=" + (parsed.entryCount ?? 0))
          }
        } else {
          last = ""
          stable = 0
          if (focusGuard || strategyResetsPartial(profile)) job.partial = ""
        }
      }
      if (job.state !== "pending") return
      const spent = Date.now() - cycleStarted
      if (spent < pollMs) await sleep(pollMs - spent)
    }
    if (job.state === "pending") {
      const limitMinutes = Math.max(1, Math.round(limitMs / 60000))
      failJob(job, "等" + name + "回复超时（" + limitMinutes + "分钟），请到电脑查看。", true)
      log("[xiaoyi-voice-bridge] reply timeout requestId=" + job.requestId + " target=" + (profile && profile.id))
    }
  } catch (err) {
    failJob(job, name + "回复读取失败：" + (err && err.message ? err.message : String(err)), false)
    log("[xiaoyi-voice-bridge] reply watch failed " + (err && err.message ? err.message : err))
  }
}

function strategyResetsPartial(profile) {
  const s = profile && profile.reply && profile.reply.strategy
  return s === "qoder"
}

function failJob(job, message, timeout) {
  if (!job || job.state === "done" || job.state === "error") return
  job.state = "error"
  job.error = message
  job.timeout = !!timeout
  job.finishedAt = Date.now()
}
