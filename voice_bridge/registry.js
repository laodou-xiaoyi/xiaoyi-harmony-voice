// 应用注册表：把"识别现有 AI 软件"从代码里搬进数据。
// profiles.json 是内置注册表；profiles.local.json 是用户本地覆盖（追加/覆盖/禁用）。
// 新增一个 AI 客户端 = 加一段 JSON，不改代码。
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))

export const DEFAULT_PROFILES_FILE = path.join(HERE, "profiles.json")
export const DEFAULT_LOCAL_PROFILES_FILE = path.join(HERE, "profiles.local.json")

const DEFAULT_REPLY = {
  strategy: "baseline-diff",
  pollMs: 300,
  stablePolls: 3,
  timeoutMs: 420000,
  questionPrefixRegex: /^(你|我|You|Me|User|助手)\s*[:：]\s*/i,
  generatingRegex: /^(正在思考|正在生成|正在回答|思考中|生成中|正在输入|正在工作中|正在执行)$/,
  generatingButtonRegex: /^(停止|停止生成|停止回答|取消生成|停止执行)$/,
}
const DEFAULT_ATTACHMENTS = { image: false, file: false }
const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,31}$/

function norm(s) { return String(s ?? "").trim().toLowerCase() }

function normalizeProfile(raw, index) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`profiles[${index}] 不是对象`)
  const id = String(raw.id ?? "").trim()
  if (!ID_PATTERN.test(id)) throw new Error(`profiles[${index}].id 非法："${id}"`)
  const match = raw.match ?? {}
  const exe = (Array.isArray(match.exe) ? match.exe : []).map(norm).filter(Boolean)
  const titleContains = (Array.isArray(match.titleContains) ? match.titleContains : []).map(String).filter(Boolean)
  const windowClass = (Array.isArray(match.windowClass) ? match.windowClass : []).map(String).filter(Boolean)
  if (!exe.length && !windowClass.length) throw new Error(`profile "${id}": match 至少要有 exe 或 windowClass`)
  const titleAny = match.titleAny === true
  let titleRegex = null
  if (typeof match.titleRegex === "string" && match.titleRegex) {
    try { titleRegex = new RegExp(match.titleRegex, "i") } catch (e) { throw new Error(`profile "${id}": titleRegex 非法：${e.message}`) }
  }
  const focus = raw.focus && typeof raw.focus === "object" ? raw.focus : null
  if (focus) {
    if (typeof focus.classNameContains === "string") focus.classNameContains = [focus.classNameContains]
    if (!Array.isArray(focus.classNameContains)) focus.classNameContains = []
    if (typeof focus.excludeClassNameContains === "string") focus.excludeClassNameContains = [focus.excludeClassNameContains]
    if (!Array.isArray(focus.excludeClassNameContains)) focus.excludeClassNameContains = []
    if (typeof focus.nameContains === "string") focus.nameContains = [focus.nameContains]
    if (!Array.isArray(focus.nameContains)) focus.nameContains = []
    if (typeof focus.nameEquals === "string") focus.nameEquals = focus.nameEquals
    else delete focus.nameEquals
    if (typeof focus.controlType === "string") focus.controlType = focus.controlType
    else delete focus.controlType
  }
  const reply = raw.reply === null ? null : { ...DEFAULT_REPLY, ...(raw.reply && typeof raw.reply === "object" ? raw.reply : {}) }
  if (reply) {
    reply.timeoutMs = Number.isFinite(reply.timeoutMs) ? reply.timeoutMs : DEFAULT_REPLY.timeoutMs
    reply.pollMs = Math.max(60, Number(reply.pollMs) || DEFAULT_REPLY.pollMs)
    reply.stablePolls = Math.max(1, Math.round(Number(reply.stablePolls) || DEFAULT_REPLY.stablePolls))
    if (typeof reply.ignoreLineRegex === "string" && reply.ignoreLineRegex) {
      try { reply.ignoreLineRegex = new RegExp(reply.ignoreLineRegex, "i") } catch (e) { throw new Error(`profile "${id}": reply.ignoreLineRegex 非法：${e.message}`) }
    } else delete reply.ignoreLineRegex
    if (typeof reply.generatingRegex === "string" && reply.generatingRegex) {
      try { reply.generatingRegex = new RegExp(reply.generatingRegex, "i") } catch (e) { throw new Error(`profile "${id}": reply.generatingRegex 非法：${e.message}`) }
    } else delete reply.generatingRegex
    if (typeof reply.generatingButtonRegex === "string" && reply.generatingButtonRegex) {
      try { reply.generatingButtonRegex = new RegExp(reply.generatingButtonRegex, "i") } catch (e) { throw new Error(`profile "${id}": reply.generatingButtonRegex 非法：${e.message}`) }
    } else delete reply.generatingButtonRegex
    if (typeof reply.questionPrefixRegex === "string" && reply.questionPrefixRegex) {
      try { reply.questionPrefixRegex = new RegExp(reply.questionPrefixRegex) } catch (e) { throw new Error(`profile "${id}": reply.questionPrefixRegex 非法：${e.message}`) }
    } else delete reply.questionPrefixRegex
  }
  return {
    id,
    name: String(raw.name ?? id),
    channel: String(raw.channel ?? "uia"),
    verified: raw.verified === true,
    legacySubmitReason: typeof raw.legacySubmitReason === "string" ? raw.legacySubmitReason : null,
    match: { exe, titleContains, windowClass, titleAny, titleRegex },
    focus,
    requireChatFocus: raw.requireChatFocus === true,
    send: raw.send === true,
    focusFallback: raw.focusFallback === "window" ? "window" : null,
    writeMode: String(raw.writeMode ?? "sendinput"),
    reply,
    attachments: { ...DEFAULT_ATTACHMENTS, ...(raw.attachments && typeof raw.attachments === "object" ? raw.attachments : {}) },
  }
}

export function loadRegistry({ file = DEFAULT_PROFILES_FILE, localFile = DEFAULT_LOCAL_PROFILES_FILE, log = () => {} } = {}) {
  const builtin = JSON.parse(fs.readFileSync(file, "utf8"))
  const profiles = (Array.isArray(builtin.profiles) ? builtin.profiles : []).map(normalizeProfile)
  const byId = new Map(profiles.map(p => [p.id, p]))
  let local = []
  if (localFile && fs.existsSync(localFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(localFile, "utf8"))
      local = Array.isArray(parsed.profiles) ? parsed.profiles : []
      for (const raw of local) {
        const p = normalizeProfile(raw, byId.size)
        byId.set(p.id, p)
      }
      if (Array.isArray(parsed.disabled)) {
        for (const id of parsed.disabled) byId.delete(String(id))
      }
    } catch (e) {
      log("[xiaoyi-voice-bridge] profiles.local.json 读取失败，使用内置注册表：" + (e && e.message ? e.message : e))
    }
  }
  return {
    profiles: [...byId.values()],
    byId,
    local,
    file,
  }
}

// 运行时可热重载的注册表：profiles.json / profiles.local.json 的 mtime 变了就重建。
// 改注册表（加 AI、调规则）不用重启桥。
export function createRegistry(opts = {}) {
  const file = opts.file ?? DEFAULT_PROFILES_FILE
  const localFile = opts.localFile ?? DEFAULT_LOCAL_PROFILES_FILE
  const log = opts.log ?? (() => {})
  let cache = null
  function mtimeOf(f) {
    try { return fs.statSync(f).mtimeMs } catch { return 0 }
  }
  function get() {
    const stamp = mtimeOf(file) + ":" + mtimeOf(localFile)
    if (cache && cache.stamp === stamp) return cache.registry
    const registry = loadRegistry({ file, localFile, log })
    cache = { stamp, registry }
    return registry
  }
  return { get, file, localFile }
}

export function matchWindow(registry, win) {
  if (!win || typeof win !== "object") return null
  const exe = norm(win.exe)
  const title = String(win.title ?? "")
  const cls = String(win.className ?? "")
  for (const p of registry.profiles) {
    const m = p.match
    if (m.exe.length && !m.exe.includes(exe)) continue
    if (m.windowClass.length && !m.windowClass.some(c => c.toLowerCase() === cls.toLowerCase())) continue
    if (m.titleRegex) {
      if (!m.titleRegex.test(title)) continue
    } else if (m.titleContains.length) {
      if (!m.titleContains.some(t => title.toLowerCase().includes(t.toLowerCase()))) continue
    } else if (!m.titleAny) {
      continue
    }
    return p
  }
  return null
}

// 先使用快速线程返回的 profile id；若该线程偶发返回空值，再用同一份前台窗口信息
// 走完整注册表匹配，避免 AI 窗口被短暂误判成普通输入框。
export function resolveWindowProfile(registry, kind, win) {
  const direct = kind && registry && registry.byId ? registry.byId.get(kind) : null
  return direct || matchWindow(registry, win)
}

// 装手机还是老 APK：它只认三个旧的 submitReason。
// 新接入的 AI 复用通用值，手机端显示中性 "AI：" 并轮询 /voice/reply；新 APK 用 target/targetName。
export function phoneSubmitReason(profile) {
  if (!profile || !profile.send || !profile.reply) return "not_chat_window"
  if (profile.legacySubmitReason) return profile.legacySubmitReason
  return "chat_window_dsh"
}

// 标题里带 AI 品牌、但注册表没匹配上的窗口——报告给用户，方便补 profile。
export const AI_BRAND_TITLE = /(?:chatgpt|claude|kimi|deepseek|豆包|元宝|通义|文心|智谱|清言|星火|讯飞|gemini|copilot|grok|perplexity)/i

export function classifyWindow(registry, win) {
  const profile = matchWindow(registry, win)
  if (profile) return { kind: "supported", profile }
  const title = String(win ? (win.title ?? "") : "")
  if (AI_BRAND_TITLE.test(title)) return { kind: "candidate", profile: null }
  return { kind: "other", profile: null }
}
