// 小逸语音桥（通用版）。
// 设计思路回到最初目的：手机是 AI 的耳朵（本地听写）、嘴巴（写进任何可编辑文本框，
// 或发给任何能对话的 AI 并把回复读回手机）、眼睛（拍照/文件给 AI）。
// - 应用识别不再写死：profiles.json 是注册表，任何 AI 客户端只加一份 JSON。
// - 回复回传：DSH 走宿主 API 通道（原语义不变）；豆包/Qoder 保留已验证提取器；
//   其余 AI（元宝、网页版等）走通用"基线差分"提取，未实测的 profile 会在响应里标注。
// - 先看后发：未识别窗口只写字、绝不自动回车；识别失败宁可报错，绝不盲写盲发。
// - 隐私：日志不写听写/聊天文字；token 常量时间比较；健康检查不回显会话号。
import http from "node:http"
import https from "node:https"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import os from "node:os"
import { ClassicLevel } from "classic-level"
import { createDictationService, createWinInjector } from "./dictation.js"
import { createRegistry, matchWindow, resolveWindowProfile, phoneSubmitReason, classifyWindow } from "./registry.js"
import { createUiaClient } from "./uia_client.js"
import { watchUiaReply, doubaoFocusedSnapshotOk } from "./reply_engine.js"
import { findNewDoubaoComposerImages, findNewDoubaoComposerFile } from "./doubao_reply_extract.js"
import { findNewImages, findNewFileCards } from "./attachment_verify.js"
import { isChatGptDesktopGenerating } from "./chatgpt_desktop_extract.js"
import { resolveWorkbuddyProjectsRoot, snapshotWorkbuddySessions, watchWorkbuddyReply } from "./workbuddy_desktop.js"
import { resolveOrcaSessionDb, snapshotOrcaSessions, watchOrcaReply } from "./orca_desktop.js"
import { cleanReplyForDisplay } from "./reply_format.js"
import { speechSegments } from "./stream/speech_segments.mjs"
export const name = "xiaoyi-voice-bridge"
export const inject = ["sessionController"]
const BRIDGE_VERSION = "0.6.0"
const MAX_BODY = 64 * 1024
const MAX_PHOTO_BODY = 16 * 1024 * 1024
const MAX_FILE_BODY = 64 * 1024 * 1024
export const MAX_LIVE_TEXT_CHARS = 1000
const DICT_REPLY_TIMEOUT_MS = 420000
const DICT_REPLY_TIMEOUT_MINUTES = Math.round(DICT_REPLY_TIMEOUT_MS / 60000)
const DOUBAO_ATTACH_VERIFY_MS = 8000
const HTTP_DEDUPE_TTL_MS = 120000
const ATTACHMENT_TTL_MS = 24 * 60 * 60 * 1000

// 手机本地听写（离线模型）常把"小逸"写成同音的"小艺"。接收入口统一纠正：
// 只把"小艺"替换为"小逸"，其余文字原样保留。
function correctXiaoyiName(text) {
  if (typeof text !== "string" || !text.includes("小艺")) return text
  return text.split("小艺").join("小逸")
}

// DSH keeps the currently viewed conversation in the renderer's localStorage.
// Chromium shares that value through a LevelDB store; read a private snapshot
// on demand so the bridge follows whichever conversation the user is viewing.
const UI_SELECTION_STORAGE_KEY = Buffer.from("_dsh-app://app\u0000\u0001dsh.sessions.current", "utf8")
const SESSION_ID_PATTERN = /^session-[0-9a-fA-F-]{36}$/
function decodeChromiumLocalStorageValue(raw) {
  if (!raw || raw.length < 2) return null
  const encoding = raw[0]
  const payload = raw.subarray(1)
  if (encoding === 0) return payload.toString("utf16le")
  return payload.toString("utf8")
}

async function readSelectedUiSession(storageDir) {
  if (!storageDir || !fs.existsSync(storageDir)) return null
  const snapshot = fs.mkdtempSync(path.join(os.tmpdir(), "xiaoyi-voice-ls-"))
  let db = null
  try {
    for (const name of fs.readdirSync(storageDir)) {
      if (!/^(CURRENT|MANIFEST-.*|.*\.(ldb|log|sst))$/.test(name)) continue
      fs.copyFileSync(path.join(storageDir, name), path.join(snapshot, name))
    }
    db = new ClassicLevel(snapshot, { keyEncoding: "buffer", valueEncoding: "buffer" })
    await db.open()
    let raw
    try {
      raw = await db.get(UI_SELECTION_STORAGE_KEY)
    } catch (error) {
      if (error && error.code === "LEVEL_NOT_FOUND") return null
      throw error
    }
    const decoded = decodeChromiumLocalStorageValue(raw)
    if (!decoded) return null
    const parsed = JSON.parse(decoded)
    const sessionId = typeof parsed?.sessionId === "string" ? parsed.sessionId : ""
    return SESSION_ID_PATTERN.test(sessionId) ? sessionId : null
  } catch (error) {
    console.error("[xiaoyi-voice-bridge] could not read the currently viewed DSH session", error)
    return null
  } finally {
    if (db) { try { await db.close() } catch {} }
    try { fs.rmSync(snapshot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }) } catch {}
  }
}

function readBinaryBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let overflow = false
    req.on("data", (chunk) => {
      if (overflow) return
      size += chunk.length
      // 继续把超限请求读完再拒绝，让客户端能收到明确的 413，而不是连接被重置。
      if (size > limit) { overflow = true; chunks.length = 0; return }
      chunks.push(chunk)
    })
    req.on("end", () => { if (overflow) reject(new Error("body too large")); else resolve(Buffer.concat(chunks)) })
    req.on("error", (error) => reject(error))
  })
}
function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "Connection": "close",
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let overflow = false
    req.on("data", (chunk) => {
      if (overflow) return
      size += chunk.length
      if (size > MAX_BODY) { overflow = true; chunks.length = 0; return }
      chunks.push(chunk)
    })
    req.on("end", () => {
      if (overflow) reject(new Error("body too large"))
      else resolve(Buffer.concat(chunks).toString("utf8"))
    })
    req.on("error", reject)
  })
}

// 常量时间比较，避免按长度/前缀猜 token。
async function readJsonObject(req, res, allowEmpty = false) {
  let raw
  try {
    raw = await readBody(req)
  } catch (error) {
    const tooLarge = error && error.message === "body too large"
    sendJson(res, tooLarge ? 413 : 400, { ok: false, state: "error", code: tooLarge ? "body_too_large" : "bad_request", error: tooLarge ? "请求过大" : "请求不是合法的 JSON" })
    return null
  }
  if (!raw.trim()) {
    if (allowEmpty) return {}
    sendJson(res, 400, { ok: false, state: "error", code: "bad_request", error: "请求体不能为空" })
    return null
  }
  try {
    const value = JSON.parse(raw)
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not_object")
    return value
  } catch {
    sendJson(res, 400, { ok: false, state: "error", code: "bad_request", error: "请求不是合法的 JSON" })
    return null
  }
}
function tokenMatches(supplied, expected) {
  if (!expected) return false
  const a = Buffer.from(String(supplied), "utf8")
  const b = Buffer.from(String(expected), "utf8")
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}
function sha256Buffer(value) {
  return crypto.createHash("sha256").update(value).digest("hex")
}
// 只要前台是注册表识别到的 AI/聊天窗口，就走原对话流程；
// 只有普通可编辑框（profile 为空）才进入实时听写。
export function isLiveDictationEligible(profile) {
  return !profile
}

// 手机主按钮默认始终走 AI 对话；只有用户明确点“实时听写”时才允许进入普通输入框同步。
// 同时保留 profile 判断，防止已识别的 AI/聊天窗口被误写进输入框。
export function shouldStartLiveDictation(payload, profile) {
  return !!(payload && payload.explicitLive === true) && isLiveDictationEligible(profile)
}

// AI 主按钮只允许发送到已确认支持对话的 AI 窗口。普通文档必须明确走实时听写。
export function isConfirmedAiTarget(profile) {
  return !!(profile && profile.send === true && profile.reply)
}
// 独立 WiFi 桥不能把 DSH 偷转到后台 CLI；配置了本机 DSH 桌面桥时必须走代理。
export function shouldProxyDshDesktop(standalone, profile, config) {
  return !!(standalone && profile && profile.id === "dsh" && config && config.dshPluginUrl && config.dshPluginToken)
}

export function isLiveTextTooLong(text) {
  return String(text ?? "").length > MAX_LIVE_TEXT_CHARS
}

export function normalizeImagePrompt(value) { return String(value ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 500) }
export function buildDshAttachmentPrompt(filePath, isImage = false, prompt = "") { const p = normalizeImagePrompt(prompt); return (isImage ? "看这张图片（read_image）：" : "看这个文件：") + filePath + (p ? "\n" + p : "") }
export function apply(ctx, config) {
  const cfg = config ?? {}
  const port = Number(cfg.port) || 17890
  const host = String(cfg.host ?? "127.0.0.1")
  const token = String(cfg.token ?? process.env.XIAOYI_VOICE_TOKEN ?? "")
  const configuredSession = String(cfg.sessionId ?? "")
  const tlsCert = cfg.tlsCert ? String(cfg.tlsCert) : ""
  const tlsKey = cfg.tlsKey ? String(cfg.tlsKey) : ""
  if (!!tlsCert !== !!tlsKey) throw new Error("xiaoyi-voice-bridge: tlsCert and tlsKey must be configured together")
  const tlsOptions = tlsCert ? { cert: fs.readFileSync(tlsCert), key: fs.readFileSync(tlsKey) } : null
  const attachmentRoot = String(cfg.attachmentDir ?? path.join(os.tmpdir(), "xiaoyi-voice-attachments"))
  const attachmentTtlMs = Number.isFinite(Number(cfg.attachmentTtlMs)) ? Math.max(60000, Number(cfg.attachmentTtlMs)) : ATTACHMENT_TTL_MS
  // standalone：独立便携桥模式；DSH 桌面请求通过本机 DSH 插件桥代理，不转后台 CLI。
  const standalone = cfg.standalone === true
  const dshPluginUrl = String(cfg.dshPluginUrl ?? "").replace(/\/+$/, "")
  const dshPluginToken = String(cfg.dshPluginToken ?? "")
  const dshDesktopProxyEnabled = shouldProxyDshDesktop(standalone, { id: "dsh" }, {
    dshPluginUrl,
    dshPluginToken,
  })
  if (!standalone && !configuredSession) throw new Error("xiaoyi-voice-bridge: config.sessionId is required")
  if (!token) throw new Error("xiaoyi-voice-bridge: config.token is required")
  const allowedVoicePaths = new Set([
    "/voice/health", "/voice/targets", "/voice/live/start", "/voice/live/update", "/voice/live/end",
    "/voice/text", "/voice/dictate", "/voice/dictate/reply", "/voice/image", "/voice/file",
  ])
  const requestMetrics = { requests: 0, errors: 0, totalMs: 0, maxMs: 0, modelCalls: 0, samples: [] }
  const metricsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "logs")
  const metricsLog = path.join(metricsDir, "metrics-" + port + ".jsonl")
  try { fs.mkdirSync(metricsDir, { recursive: true }) } catch {}
  function recordRequestMetric(method, route, status, durationMs) {
    requestMetrics.requests++
    if (status >= 400 || status < 200) requestMetrics.errors++
    requestMetrics.totalMs += durationMs
    requestMetrics.maxMs = Math.max(requestMetrics.maxMs, durationMs)
    requestMetrics.samples.push(durationMs)
    if (requestMetrics.samples.length > 500) requestMetrics.samples.shift()
    const modelCall = method === "POST" && ["/voice/image", "/voice/file"].includes(route) && status >= 200 && status < 300
    if (modelCall) requestMetrics.modelCalls++
    try {
      fs.appendFileSync(metricsLog, JSON.stringify({ at: new Date().toISOString(), route, method, status, durationMs, modelCall }) + "\n")
    } catch {}
  }
  function metricsView() {
    const ordered = [...requestMetrics.samples].sort((a, b) => a - b)
    const p95 = ordered.length ? ordered[Math.min(ordered.length - 1, Math.floor((ordered.length - 1) * 0.95))] : 0
    return {
      requests: requestMetrics.requests,
      errors: requestMetrics.errors,
      errorRatePercent: requestMetrics.requests ? +(requestMetrics.errors * 100 / requestMetrics.requests).toFixed(2) : 0,
      avgMs: requestMetrics.requests ? +(requestMetrics.totalMs / requestMetrics.requests).toFixed(2) : 0,
      p95Ms: +p95.toFixed(2),
      maxMs: requestMetrics.maxMs,
      modelCalls: requestMetrics.modelCalls,
      directPaidApiCostUsd: 0,
      costNote: "Desktop AI apps bill separately; the bridge makes no metered API call directly.",
    }
  }

  const selectionStorageDir = String(cfg.localStorageDir ?? process.env.XIAOYI_DSH_LOCAL_STORAGE_DIR ?? path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "@deepseek-ai", "dsh-desktop", "Local Storage", "leveldb"))
  let targetSession = configuredSession
  let selectionSource = "config"
  let selectionCheckedAt = 0
  let resolvingSelection = null

  // 应用注册表 + 常驻注入器 + 常驻 UIA 快照进程 + 听写服务。
  // createRegistry 按 mtime 热重载 profiles.json：改注册表不用重启桥。
  const registry = createRegistry({ log: (line) => console.log(line) })
  const reg = () => registry.get()
  const winInjector = createWinInjector({ blockPid: process.pid })
  const uia = createUiaClient({ log: (line) => console.log(line) })
  const dictation = createDictationService({
    inject: (text, options) => winInjector.inject(text, options),
    dispose: () => { winInjector.dispose(); uia.dispose() },
  })
  async function resolveTargetSession() {
    if (resolvingSelection) return resolvingSelection
    resolvingSelection = (async () => {
      let selected = null
      for (let attempt = 0; attempt < 3 && !selected; attempt++) {
        selected = await readSelectedUiSession(selectionStorageDir)
        if (!selected) await new Promise(resolve => setTimeout(resolve, 40))
      }
      if (selected) {
        selectionCheckedAt = Date.now()
        selectionSource = "ui"
        if (selected !== targetSession) {
          console.log("[xiaoyi-voice-bridge] followed current DSH window")
          targetSession = selected
        }
      }
      return targetSession
    })().finally(() => { resolvingSelection = null })
    return resolvingSelection
  }
  // ---- 前台目标解析（注册表驱动） ----
  async function foregroundTarget() {
    let kind = ""
    try { kind = await winInjector.foregroundKind() } catch {}
    let profile = kind ? reg().byId.get(kind) : null
    let hwnd = 0
    let exe = ""
    let title = ""
    let className = ""
    try {
      const wins = await uia.windows()
      const fg = wins.find(w => w && w.foreground) || null
      if (fg) {
        hwnd = Number(fg.hwnd) || 0
        exe = String(fg.exe ?? "")
        title = String(fg.title ?? "")
        className = String(fg.class ?? "")
        if (!profile) {
          profile = resolveWindowProfile(reg(), "", { exe, title, className })
        }
      }
    } catch {}
    return { profile, kind, hwnd, exe, title, className }
  }

  async function requestDshPlugin(method, pathname, payload, timeoutMs = 12000) {
    if (!dshDesktopProxyEnabled) {
      return { status: 503, body: { ok: false, state: "error", code: "DSH_DESKTOP_UNAVAILABLE", error: "DSH 桌面桥还没配置，不能用后台 CLI 代替。" } }
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(dshPluginUrl + pathname, {
        method,
        signal: controller.signal,
        headers: { "Content-Type": "application/json", "X-Xiaoyi-Token": dshPluginToken },
        body: payload === null || payload === undefined ? undefined : JSON.stringify(payload),
      })
      const raw = await response.text()
      let body = {}
      try { body = raw ? JSON.parse(raw) : {} } catch {}
      return { status: response.status, body }
    } catch (error) {
      return {
        status: 503,
        body: { ok: false, state: "error", code: "DSH_DESKTOP_UNAVAILABLE", error: "没连到 DSH 桌面插件桥，请确认 DeepSeek Harness 正在运行。" },
      }
    } finally {
      clearTimeout(timer)
    }
  }
  async function decideVoiceTarget(payload) {
    const target = await foregroundTarget()
    if (payload.requireAiTarget === true && !isConfirmedAiTarget(target.profile)) {
      return {
        kind: "reject",
        target,
        status: 422,
        body: {
          ok: false,
          state: "error",
          code: "AI_TARGET_NOT_FOUND",
          error: "没检测到可用的 AI 对话窗口。请先把电脑切到 ChatGPT、DeepSeek、豆包或 WorkBuddy 的聊天输入框；普通文档请改用手机上的“实时听写”按钮。",
        },
      }
    }
    if (standalone && target.profile && target.profile.id === "dsh") return { kind: "dsh-proxy", target }
    return { kind: "desktop", target }
  }

  const jobs = new Map()
  const order = []
  const httpDedupe = new Map()
  const runningDshTurns = new Map()
  let active = null
  let liveDictation = null
  const liveStats = { starts: 0, chunks: 0, textDeltas: 0, textChars: 0, lastChunkType: "" }

  // ---- 回复回传（统一 job 存储；DSH 事件通道 + UIA 通道共用） ----
  const dictationReplyJobs = new Map()
  let dshEventSeq = 0
  let dshExpectation = null
  const lastTurnBySession = new Map()
  // 按应用分开的活跃回复任务：同一应用的请求互相取代；
  // 不同应用（比如元宝的图片 vs Qoder 的文字）互不干扰。
  const uiaActiveJobs = new Map()
  let replyRelayClosed = false
  // 上一次"没检测到可编辑文本框"等失败瞬间的现场快照（只读诊断用，不含输入内容）
  const replySleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
  function pruneHttpDedupe() {
    const now = Date.now()
    for (const [key, entry] of httpDedupe) {
      if (entry.expiresAt <= now) httpDedupe.delete(key)
    }
    while (httpDedupe.size > 64) httpDedupe.delete(httpDedupe.keys().next().value)
  }
  function getHttpDedupe(key, fingerprint) {
    pruneHttpDedupe()
    const entry = httpDedupe.get(key)
    if (!entry) return null
    if (entry.fingerprint !== fingerprint) return { conflict: true }
    return entry
  }
  function rememberHttpDedupe(key, fingerprint, status, body) {
    httpDedupe.set(key, { fingerprint, status, body: { ...body }, expiresAt: Date.now() + HTTP_DEDUPE_TTL_MS })
    pruneHttpDedupe()
  }
  function getRunningTurns(sessionId) {
    let set = runningDshTurns.get(sessionId)
    if (!set) { set = new Set(); runningDshTurns.set(sessionId, set) }
    return set
  }
  function dshBusy(sessionId) {
    return !!(sessionId && runningDshTurns.get(sessionId)?.size)
  }
  function clearJobTimer(job) {
    if (job && job.timer) { clearTimeout(job.timer); job.timer = null }
  }
  function cleanupJobFiles(job) {
    if (!job || !Array.isArray(job.cleanupPaths)) return
    for (const file of job.cleanupPaths) {
      try { fs.rmSync(file, { force: true }) } catch {}
    }
    job.cleanupPaths = []
  }
  function armDshJobTimeout(job) {
    clearJobTimer(job)
    job.timer = setTimeout(() => {
      if (!job || job.state === "done" || job.state === "error") return
      job.state = "error"
      job.error = "等待DSH回复超时（" + DICT_REPLY_TIMEOUT_MINUTES + "分钟），请到电脑查看。"
      job.finishedAt = Date.now()
      job.timer = null
      if (active === job) active = null
      cleanupJobFiles(job)
      console.log("[xiaoyi-voice-bridge] reply timeout requestId=" + job.requestId + " target=dsh")
    }, DICT_REPLY_TIMEOUT_MS)
    if (job.timer.unref) job.timer.unref()
  }
  function sweepAttachmentFiles() {
    let removed = 0
    const walk = (dir) => {
      let entries = []
      try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const entry of entries) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else {
          try {
            if (Date.now() - fs.statSync(full).mtimeMs > attachmentTtlMs) { fs.rmSync(full, { force: true }); removed++ }
          } catch {}
        }
      }
    }
    walk(attachmentRoot)
    if (removed) console.log("[xiaoyi-voice-bridge] attachment ttl cleanup removed=" + removed)
  }
  sweepAttachmentFiles()
  const attachmentSweepTimer = setInterval(sweepAttachmentFiles, 60 * 60 * 1000)
  if (attachmentSweepTimer.unref) attachmentSweepTimer.unref()

  function extractContentText(content) {
    if (typeof content === "string") return content
    if (!Array.isArray(content)) return ""
    let out = ""
    for (const part of content) {
      if (part && part.type === "text" && typeof part.text === "string") out += part.text
    }
    return out
  }
  function normalizeMatchText(s) {
    return String(s || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim()
  }
  function rememberDictationReply(job) {
    dictationReplyJobs.set(job.requestId, job)
    while (dictationReplyJobs.size > 64) dictationReplyJobs.delete(dictationReplyJobs.keys().next().value)
  }
  function failDictReply(job, message, timeout) {
    if (!job || job.state === "done" || job.state === "error") return
    job.state = "error"
    job.error = message
    job.timeout = !!timeout
    job.finishedAt = Date.now()
  }

  // ---- DSH 通道：期望匹配（原语义原样保留） ----
  function armDshExpectation(payload) {
    if (!payload || payload.autoSubmit !== true || typeof payload.text !== "string") return null
    const requestId = typeof payload.requestId === "string" ? payload.requestId : ""
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(requestId)) return null
    const text = normalizeMatchText(payload.text)
    if (!text) return null
    if (dshExpectation) {
      if (dshExpectation.timer) { clearTimeout(dshExpectation.timer); dshExpectation.timer = null }
      failDictReply(dshExpectation.job, "被新的DSH请求取代了，请查看电脑。")
      console.log("[xiaoyi-voice-bridge] dsh expectation superseded " + dshExpectation.requestId)
      dshExpectation = null
    }
    const job = { requestId, target: "dsh", targetName: "DSH", state: "pending", partial: "", speechText: "", progressAt: Date.now(), reply: "", error: "", timeout: false, startedAt: Date.now() }
    rememberDictationReply(job)
    dshExpectation = { requestId, text, afterSeq: dshEventSeq, registeredAt: Date.now(), bound: false, sessionId: null, turn: null, texts: [], timer: null, job }
    return dshExpectation
  }
  function cancelDshExpectation(exp) {
    if (!exp) return
    if (exp.timer) { clearTimeout(exp.timer); exp.timer = null }
    if (dshExpectation === exp) dshExpectation = null
    const job = exp.job
    if (job && job.state !== "done" && job.state !== "error") dictationReplyJobs.delete(exp.requestId)
  }
  function beginDshTimeout(exp) {
    if (!exp) return; if (exp.timer) { clearTimeout(exp.timer); exp.timer = null }
    exp.timer = setTimeout(() => {
      exp.timer = null
      if (dshExpectation === exp) dshExpectation = null
      const job = exp.job
      if (dictationReplyJobs.get(exp.requestId) !== job) return
      if (job.state === "done" || job.state === "error") return
      failDictReply(job, "等待DSH回复超时（" + DICT_REPLY_TIMEOUT_MINUTES + "分钟），请到电脑查看。", true)
      console.log("[xiaoyi-voice-bridge] dictate reply timeout requestId=" + exp.requestId + " target=dsh")
    }, DICT_REPLY_TIMEOUT_MS)
    if (exp.timer.unref) exp.timer.unref()
  }
  function observeDshSessionEvent(session, event, seq) {
    const sid = session && session.id
    if (!sid || !event) return
    if (event.type === "turn/start" && event.data && typeof event.data.turn === "number") lastTurnBySession.set(sid, event.data.turn)
    const exp = dshExpectation
    if (!exp || seq <= exp.afterSeq) return
    const job = exp.job
    if (!exp.bound) {
      if (event.type !== "user/message" || !event.data) return
      const got = normalizeMatchText(extractContentText(event.data.content ?? (event.data.message && event.data.message.content)))
      if (got !== exp.text) return
      const turn = typeof event.data.turn === "number" ? event.data.turn : lastTurnBySession.get(sid)
      if (typeof turn !== "number") {
        console.warn("[xiaoyi-voice-bridge] dsh expectation saw matching message but no turn " + exp.requestId)
        return
      }
      exp.bound = true
      exp.sessionId = sid
      exp.turn = turn
      exp.texts = []
      console.log("[xiaoyi-voice-bridge] dsh dictate expectation matched requestId=" + exp.requestId + " session=" + sid + " turn=" + turn)
      return
    }
    if (sid !== exp.sessionId || !event.data) return
    if (event.type === "assistant/message" && event.data.turn === exp.turn) {
      const text = extractContentText(event.data.message && event.data.message.content)
      if (text.trim()) {
        exp.texts.push(text); job.partial = exp.texts.join("\n").trim(); job.speechText = job.partial; job.progressAt = Date.now(); beginDshTimeout(exp)
      }
      return
    }
    if (event.type === "turn/end" && event.data.turn === exp.turn) {
      const reply = exp.texts.join("\n").trim()
      const reason = (event.data.reason && event.data.reason.kind) || null
      if (reply) {
        job.state = "done"
        job.reply = reply; job.speechText = job.partial || reply
        job.reason = reason
        job.finishedAt = Date.now()
        console.log("[xiaoyi-voice-bridge] dictate reply done requestId=" + exp.requestId + " target=dsh chars=" + reply.length + " ms=" + (Date.now() - job.startedAt))
      } else if (reason && reason !== "completed") {
        failDictReply(job, "DSH这一轮没有正常完成（" + reason + "）")
      } else {
        failDictReply(job, "DSH这一轮没有文字回复。")
      }
      if (exp.timer) { clearTimeout(exp.timer); exp.timer = null }
      if (dshExpectation === exp) dshExpectation = null
    }
  }
  // ---- UIA 通道：统一回复监听（策略由 profile 决定） ----
  function startUiaReplyWatch(requestId, text, { profile, baseline, mode = "text" }) {
    if (replyRelayClosed) return
    const name = profile.name
    const prev = uiaActiveJobs.get(profile.id)
    if (prev && prev.state === "pending" && prev.requestId !== requestId) {
      failDictReply(prev, "被新的" + name + "请求取代了，请到电脑查看。")
    }
    const job = {
      requestId,
      target: profile.id,
      targetName: name,
      state: "pending",
      partial: "",
      reply: "",
      error: "",
      timeout: false,
      startedAt: Date.now(),
      watchStartedAt: Date.now(),
    }
    rememberDictationReply(job)
    uiaActiveJobs.set(profile.id, job)
    console.log("[xiaoyi-voice-bridge] reply watch started requestId=" + requestId + " target=" + profile.id + " mode=" + mode)
    watchUiaReply({ job, profile, uia, baseline, questionText: text, mode, closed: () => replyRelayClosed, log: (line) => console.log(line), sleep: replySleep, timeoutMs: Number.isFinite(Number(profile && profile.reply && profile.reply.timeoutMs)) ? Number(profile.reply.timeoutMs) : DICT_REPLY_TIMEOUT_MS }).finally(() => {
      if (uiaActiveJobs.get(profile.id) === job && job.state !== "pending") uiaActiveJobs.delete(profile.id)
    })
  }
  // 本地会话回复通道：WorkBuddy 读 JSONL，Orca 读 agent-session-domain.db；
  // 发送走 SendInput，按本轮请求配对最终正文，不读取 Electron 界面差分。
  function startLocalReplyWatch(requestId, text, { profile, baseline, matchAnyUser = false, requireAttachment = false }) {
    if (replyRelayClosed) return
    const name = profile.name
    const prev = uiaActiveJobs.get(profile.id)
    if (prev && prev.state === "pending" && prev.requestId !== requestId) {
      failDictReply(prev, "被新的" + name + "请求取代了，请到电脑查看。")
    }
    const job = {
      requestId,
      target: profile.id,
      targetName: name,
      state: "pending",
      partial: "",
      reply: "",
      error: "",
      timeout: false,
      startedAt: Date.now(),
      watchStartedAt: Date.now(),
    }
    rememberDictationReply(job)
    uiaActiveJobs.set(profile.id, job)
    const watchReply = profile.reply && profile.reply.strategy === "orca-local" ? watchOrcaReply : watchWorkbuddyReply
    console.log("[xiaoyi-voice-bridge] " + name + " desktop reply watch started requestId=" + requestId)
    const replyCfg = profile.reply || {}
    watchReply({
      root: resolveWorkbuddyProjectsRoot(cfg), dbPath: resolveOrcaSessionDb(cfg),
      baseline: baseline || {},
      text,
      job,
      closed: () => replyRelayClosed,
      timeoutMs: Number.isFinite(Number(replyCfg.timeoutMs)) ? Number(replyCfg.timeoutMs) : DICT_REPLY_TIMEOUT_MS,
      pollMs: Number.isFinite(Number(replyCfg.pollMs)) ? Number(replyCfg.pollMs) : 300,
      matchAnyUser,
      requireAttachment,
      onPartial: (partial) => { if (job.state === "pending") { job.partial = partial; job.speechText = partial; job.progressAt = Date.now() } },
    }).then((result) => {
      if (job.state !== "pending") return
      if (result.closed) {
        failDictReply(job, "语音桥已关闭。")
        return
      }
      if (!result.ok) {
        failDictReply(job, result.error || "读取" + name + "回复失败。", result.timeout === true)
        console.log("[xiaoyi-voice-bridge] " + name + " desktop reply failed requestId=" + requestId + " timeout=" + (result.timeout === true))
        return
      }
      job.state = "done"
      job.reply = result.text; job.speechText = job.partial || result.text
      job.reason = (profile.id === "orca" ? "orca_local_" : "workbuddy_desktop_") + (result.reason || "end_turn")
      job.finishedAt = Date.now()
      job.timing = { doneMs: job.finishedAt - job.startedAt }
      job.partial = ""
      console.log("[xiaoyi-voice-bridge] " + name + " desktop reply done requestId=" + requestId + " chars=" + result.text.length + " ms=" + job.timing.doneMs)
    }).catch((error) => {
      if (job.state !== "pending") return
      failDictReply(job, "读取" + name + "回复失败：" + (error && error.message ? error.message : String(error)), false)
      console.log("[xiaoyi-voice-bridge] " + name + " desktop reply failed requestId=" + requestId + " code=exception")
    }).finally(() => {
      if (uiaActiveJobs.get(profile.id) === job && job.state !== "pending") uiaActiveJobs.delete(profile.id)
    })
  }
  function dictationReplyView(job) {
    const base = { ok: true, requestId: job.requestId, target: job.target ?? null }
    if (job.targetName) base.targetName = job.targetName; if (job.progressAt) base.progressAt = job.progressAt
    if (job.state === "done") {
      return { ...base, state: "done", reply: cleanReplyForDisplay(job.reply), speechSegments: job.speechSegments || speechSegments(cleanReplyForDisplay(job.speechText || job.partial || job.reply), true), reason: job.reason ?? null, ...(job.timing ? { timing: job.timing } : {}) }
    }
    if (job.state === "error") {
      return { ...base, ok: false, state: job.timeout ? "timeout" : "error", error: job.error || "读取回复失败" }
    }
    if (job.partial) base.partial = cleanReplyForDisplay(job.partial); if (job.speechSegments) base.speechSegments = job.speechSegments; else if (job.speechText || job.partial) base.speechSegments = speechSegments(cleanReplyForDisplay(job.speechText || job.partial), false)
    return { ...base, state: "waiting" }
  }

  function remember(job) {
    jobs.set(job.requestId, job)
    order.push(job.requestId)
    while (order.length > 24) jobs.delete(order.shift())
  }

  ctx.on("session/event", (session, event) => {
    try {
      if (!event || !event.data) return
      dshEventSeq += 1
      const sid = session && session.id
      if (sid && typeof event.data.turn === "number") {
        if (event.type === "turn/start") getRunningTurns(sid).add(event.data.turn)
        else if (event.type === "turn/end") {
          const set = runningDshTurns.get(sid)
          if (set) {
            set.delete(event.data.turn)
            if (!set.size) runningDshTurns.delete(sid)
          }
        }
      }
      if (dshExpectation) {
        try { observeDshSessionEvent(session, event, dshEventSeq) } catch (observeError) { console.error("[xiaoyi-voice-bridge] dsh reply observer failed", observeError) }
      }
      if (!active || !session || session.id !== active.sessionId) return
      if (event.type === "turn/start") {
        if (active && active.turn == null) {
          active.turn = event.data.turn
          console.log("[xiaoyi-voice-bridge] attached turn " + active.turn + " to " + active.requestId)
        }
        return
      }
      if (event.type === "assistant/message") {
        if (active && active.turn === event.data.turn) {
          const content = event.data.message && event.data.message.content
          if (Array.isArray(content)) {
            for (const part of content) {
              if (part && part.type === "text" && typeof part.text === "string" && part.text.trim()) {
                active.texts.push(part.text)
              }
            }
          }
        }
        return
      }
      if (event.type === "turn/end") {
        if (active && active.turn === event.data.turn) {
          const finished = active
          const reason = event.data.reason && event.data.reason.kind
          const reply = finished.texts.join("\n").trim()
          if (reply) {
            finished.state = "done"
            finished.reply = reply; finished.speechText = finished.partial || reply
            finished.reason = reason || null
            finished.doneAt = Date.now()
          } else if (reason && reason !== "completed") {
            finished.state = "error"
            finished.error = "这一轮没有正常完成（" + reason + "）"
          } else {
            finished.state = "done"
            finished.reply = "（这一轮没有文字回复）"
          }
          finished.finishedAt = Date.now()
          clearJobTimer(finished)
          cleanupJobFiles(finished)
          console.log("[xiaoyi-voice-bridge] finished " + finished.requestId + " state=" + finished.state + " texts=" + finished.texts.length + " partial=" + (finished.partial || "").length + " firstPartialMs=" + (finished.firstPartialAt ? (finished.firstPartialAt - finished.startedAt) : -1) + " totalMs=" + (Date.now() - finished.startedAt))
          active = null
        }
      }
    } catch (error) {
      console.error("[xiaoyi-voice-bridge] event handler failed", error)
    }
  })
  ctx.on("agent/assistant-stream", ({ agent, frame }) => {
    try {
      if (!active || !agent || !agent.session || agent.session.id !== active.sessionId) return
      if (!frame) return
      if (frame.type === "start") {
        liveStats.starts++
        if (active.turn == null) active.turn = frame.turn
        if (active.turn === frame.turn) active.attemptId = frame.attemptId
        return
      }
      if (frame.type === "chunk" && active.attemptId === frame.attemptId) {
        liveStats.chunks++
        const chunk = frame.chunk
        if (chunk && chunk.type) liveStats.lastChunkType = chunk.type
        if (chunk && chunk.type === "text-delta" && typeof chunk.text === "string") {
          liveStats.textDeltas++
          liveStats.textChars += chunk.text.length
          if (!active.partial) active.firstPartialAt = Date.now()
          active.partial = (active.partial || "") + chunk.text
          active.speechText = active.partial; active.progressAt = Date.now(); if (Date.now() - (active.deadlineTouchedAt || 0) >= 5000) { active.deadlineTouchedAt = active.progressAt; armDshJobTimeout(active) }
        }
      }
    } catch (error) {
      console.error("[xiaoyi-voice-bridge] stream handler failed", error)
    }
  }, { global: true })

  // ---- 豆包附件流程（已验证流程原样保留，仅快照来源换成常驻 UIA 进程） ----
  async function waitForDoubaoComposerFile(beforeSnap, hwnd, expectedName, ms) {
    const deadline = Date.now() + (ms || DOUBAO_ATTACH_VERIFY_MS)
    while (!replyRelayClosed && Date.now() < deadline) {
      let snap = null
      try { snap = await uia.snapshot({ hwnd }) } catch (err) { snap = null }
      if (snap && snap.ok === true && snap.hwnd === hwnd && doubaoFocusedSnapshotOk(snap) && findNewDoubaoComposerFile(beforeSnap, snap, expectedName).length > 0) return snap
      await replySleep(200)
    }
    return null
  }
  async function waitForDoubaoComposerImage(beforeSnap, hwnd, ms) {
    const deadline = Date.now() + (ms || DOUBAO_ATTACH_VERIFY_MS)
    while (!replyRelayClosed && Date.now() < deadline) {
      let snap = null
      try { snap = await uia.snapshot({ hwnd }) } catch (err) { snap = null }
      if (snap && snap.ok === true && snap.hwnd === hwnd && doubaoFocusedSnapshotOk(snap) && findNewDoubaoComposerImages(beforeSnap, snap).length > 0) return snap
      await replySleep(200)
    }
    return null
  }

  async function runDoubaoFileAttachment(job, fileData, requestId, safeName, preSnap, prompt = "") {
    const hwnd = preSnap.hwnd
    let tmpDir = null
    let stage = "ready"
    try {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xiaoyi-doubao-file-"))
      const filePath = path.join(tmpDir, safeName)
      fs.writeFileSync(filePath, fileData)
      stage = "paste"
      const pres = await winInjector.pasteDoubaoFile(filePath, hwnd)
      if (!pres || pres.ok !== true) throw new Error("粘贴结果不是 OK")
      stage = "uia-verify"
      const after = await waitForDoubaoComposerFile(preSnap, hwnd, safeName, DOUBAO_ATTACH_VERIFY_MS)
      if (!after) {
        failDictReply(job, "不确定：文件可能已粘贴，但UIA未确认新增文件附件，未按发送。请先看电脑输入框。", false)
        console.log("[xiaoyi-voice-bridge] doubao file attachment UIA verify failed requestId=" + requestId)
        return
      }
      job.attachmentVerified = true
      stage = "enter"
      let er = null
      try { er = await submitImage(hwnd, "doubao", prompt, true) } catch (err) {
        failDictReply(job, "文件已确认在豆包输入框，但发送未能确认（" + (err && err.message ? err.message : String(err)) + "）。未自动重试；请到电脑查看，别急着重传。", false)
        return
      }
      if (!er || er.ok !== true) {
        failDictReply(job, "文件已确认在豆包输入框，但发送未能确认。未自动重试；请到电脑查看。", false)
        return
      }
      console.log("[xiaoyi-voice-bridge] doubao file submitted requestId=" + requestId + " hwnd=" + hwnd + " bytes=" + fileData.length + (prompt ? " prompt=" + prompt.length : ""))
      startUiaReplyWatch(requestId, "", { profile: reg().byId.get("doubao"), baseline: after, mode: "image" })
    } catch (err) {
      const m = err && err.message ? err.message : String(err)
      if (stage === "paste") failDictReply(job, "不确定：文件可能未粘贴成功（" + m + "），未按发送。请先看电脑输入框。", false)
      else if (stage === "uia-verify") failDictReply(job, "不确定：文件可能已粘贴，但UIA未确认新增文件附件，未按发送。请先看电脑输入框。", false)
      else failDictReply(job, "豆包文件处理失败：" + m, false)
      console.error("[xiaoyi-voice-bridge] doubao file attachment failed requestId=" + requestId, err)
    } finally {
      if (tmpDir) try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
    }
  }
  async function submitImage(hwnd, profileId, prompt, doubao = false) {
    if (!prompt) return doubao ? winInjector.submitDoubaoEnter(hwnd) : winInjector.submitEnter(hwnd, profileId)
    const pr = await winInjector.inject(prompt, { autoSubmit: true }); return (pr && pr.ok === true && pr.submitted === true) ? { ok: true } : { ok: false }
  }
  async function runDoubaoImageAttachment(job, jpeg, requestId, preSnap, prompt = "") {
    const hwnd = preSnap.hwnd
    let tmpDir = null
    let stage = "ready"
    try {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xiaoyi-doubao-img-"))
      const imgPath = path.join(tmpDir, "photo.jpg")
      fs.writeFileSync(imgPath, jpeg)
      stage = "paste"
      try {
        const pres = await winInjector.pasteDoubaoImage(imgPath, hwnd)
        if (!pres || pres.ok !== true) throw new Error("粘贴结果不是 OK")
      } finally {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
        tmpDir = null
      }
      stage = "uia-verify"
      const after = await waitForDoubaoComposerImage(preSnap, hwnd, DOUBAO_ATTACH_VERIFY_MS)
      if (!after) {
        failDictReply(job, "不确定：图片可能已粘贴，但UIA未确认新增图片节点，未按发送。请先看电脑输入框。", false)
        console.log("[xiaoyi-voice-bridge] doubao image attachment UIA verify failed requestId=" + requestId)
        return
      }
      job.imageVerified = true
      stage = "enter"
      const er = await submitImage(hwnd, "doubao", prompt, true)
      if (!er || er.ok !== true) {
        failDictReply(job, "图片已确认在豆包输入框，但发送未能确认。未自动重试；请到电脑查看。", false)
        return
      }
      console.log("[xiaoyi-voice-bridge] doubao image submitted requestId=" + requestId + " hwnd=" + hwnd + (prompt ? " prompt=" + prompt.length : ""))
      startUiaReplyWatch(requestId, "", { profile: reg().byId.get("doubao"), baseline: after, mode: "image" })
    } catch (err) {
      const m = err && err.message ? err.message : String(err)
      if (stage === "paste") failDictReply(job, "不确定：图片粘贴未完成（" + m + "），未按发送。请先看电脑输入框。", false)
      else if (stage === "uia-verify") failDictReply(job, "不确定：图片已发送到豆包窗口但未能确认已入框；未按发送。请到电脑查看。", false)
      else failDictReply(job, "豆包图片处理失败：" + m, false)
      console.error("[xiaoyi-voice-bridge] doubao image attachment failed requestId=" + requestId, err)
    } finally {
      if (tmpDir) try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
    }
  }

  // ---- 通用图片附件流程（元宝等未实测 profile）：粘贴 → UIA 确认新图片节点 → 回车 → 回复监听 ----
  async function waitForGenericComposerImage(beforeSnap, hwnd, ms) {
    const deadline = Date.now() + (ms || DOUBAO_ATTACH_VERIFY_MS)
    while (!replyRelayClosed && Date.now() < deadline) {
      let snap = null
      try { snap = await uia.snapshot({ hwnd }) } catch (err) { snap = null }
      if (snap && snap.ok === true && snap.hwnd === hwnd && findNewImages(beforeSnap, snap).length > 0) return snap
      await replySleep(200)
    }
    return null
  }
  async function runGenericImageAttachment(job, jpeg, requestId, preSnap, profile, prompt = "") {
    const hwnd = preSnap.hwnd
    let tmpDir = null
    let stage = "ready"
    try {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xiaoyi-img-"))
      const imgPath = path.join(tmpDir, "photo.jpg")
      fs.writeFileSync(imgPath, jpeg)
      stage = "paste"
      try {
        const pres = await winInjector.pasteImage(imgPath, hwnd, profile.id)
        if (!pres || pres.ok !== true) throw new Error("粘贴结果不是 OK")
      } finally {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
        tmpDir = null
      }
      const blind = !!(profile.attachments && profile.attachments.blind === true)
      let after = null
      if (blind) {
        // 盲贴（WorkBuddy 这类 UIA 读不到界面的应用）：贴完稍等直接回车，不做 UIA 确认
        await replySleep(700)
      } else {
        stage = "uia-verify"
        after = await waitForGenericComposerImage(preSnap, hwnd, DOUBAO_ATTACH_VERIFY_MS)
        if (!after) {
          failDictReply(job, "不确定：图片可能已粘贴，但UIA未确认出现图片，未按发送。请先看电脑输入框。", false)
          console.log("[xiaoyi-voice-bridge] generic image UIA verify failed requestId=" + requestId + " target=" + profile.id)
          return
        }
        job.imageVerified = true
      }
      stage = "enter"
      const er = await submitImage(hwnd, profile.id, prompt)
      if (!er || er.ok !== true) {
        failDictReply(job, (blind ? "图片已粘贴并尝试发送" : "图片已确认在输入框") + "，但发送未能确认。未自动重试；请到电脑查看。", false)
        return
      }
      console.log("[xiaoyi-voice-bridge] generic image submitted requestId=" + requestId + " target=" + profile.id + " hwnd=" + hwnd + (blind ? " blind=true" : "") + (prompt ? " prompt=" + prompt.length : ""))
      if (profile.reply) {
        if (profile.reply.strategy === "workbuddy-local") {
          startLocalReplyWatch(requestId, "", {
            profile,
            baseline: job.workbuddyBaseline || after || preSnap,
            matchAnyUser: true,
            requireAttachment: true,
          })
        } else {
          const mode = profile.reply.strategy === "chatgpt-desktop" ? "image" : "text"
          startUiaReplyWatch(requestId, "", { profile, baseline: after || preSnap, mode })
        }
      } else {
        rememberDictationReply({ requestId, target: profile.id, targetName: profile.name, state: "error", error: "已发出，但" + profile.name + "的回复读不到（界面不暴露内容），请到电脑上看回复。", timeout: false, startedAt: Date.now() })
      }
    } catch (err) {
      const m = err && err.message ? err.message : String(err)
      if (stage === "paste") failDictReply(job, "不确定：图片粘贴未完成（" + m + "），未按发送。请先看电脑输入框。", false)
      else if (stage === "uia-verify") failDictReply(job, "不确定：图片可能已粘贴，但UIA未确认出现图片，未按发送。请先看电脑输入框。", false)
      else failDictReply(job, "图片处理失败：" + m, false)
      console.error("[xiaoyi-voice-bridge] generic image attachment failed requestId=" + requestId, err)
    } finally {
      if (tmpDir) try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
    }
  }
  // ---- 通用文件附件流程（元宝等未实测 profile）：粘贴 → UIA 确认新文件名节点 → 回车 → 回复监听 ----
  async function waitForGenericComposerFile(beforeSnap, hwnd, expectedName, ms) {
    const deadline = Date.now() + (ms || DOUBAO_ATTACH_VERIFY_MS)
    while (!replyRelayClosed && Date.now() < deadline) {
      let snap = null
      try { snap = await uia.snapshot({ hwnd }) } catch (err) { snap = null }
      if (snap && snap.ok === true && snap.hwnd === hwnd && findNewFileCards(beforeSnap, snap, expectedName).length > 0) return snap
      await replySleep(200)
    }
    return null
  }
  async function runGenericFileAttachment(job, fileData, requestId, safeName, preSnap, profile, prompt = "") {
    const hwnd = preSnap.hwnd
    let tmpDir = null
    let stage = "ready"
    try {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xiaoyi-file-"))
      const filePath = path.join(tmpDir, safeName)
      fs.writeFileSync(filePath, fileData)
      stage = "paste"
      const pres = await winInjector.pasteFile(filePath, hwnd, profile.id)
      if (!pres || pres.ok !== true) throw new Error("粘贴结果不是 OK")
      const blind = !!(profile.attachments && profile.attachments.blind === true)
      let after = null
      if (blind) {
        await replySleep(700)
      } else {
        stage = "uia-verify"
        after = await waitForGenericComposerFile(preSnap, hwnd, safeName, DOUBAO_ATTACH_VERIFY_MS)
        if (!after) {
          failDictReply(job, "不确定：文件可能已粘贴，但UIA未确认出现文件卡片，未按发送。请先看电脑输入框。", false)
          console.log("[xiaoyi-voice-bridge] generic file UIA verify failed requestId=" + requestId + " target=" + profile.id)
          return
        }
        job.attachmentVerified = true
      }
      stage = "enter"
      let er = null
      try { er = await submitImage(hwnd, profile.id, prompt) } catch (err) {
        failDictReply(job, (blind ? "文件已粘贴并尝试发送" : "文件已确认在输入框") + "，但发送未能确认（" + (err && err.message ? err.message : String(err)) + "）。未自动重试；请到电脑查看，别急着重传。", false)
        return
      }
      if (!er || er.ok !== true) {
        failDictReply(job, (blind ? "文件已粘贴并尝试发送" : "文件已确认在输入框") + "，但发送未能确认。未自动重试；请到电脑查看。", false)
        return
      }
      console.log("[xiaoyi-voice-bridge] generic file submitted requestId=" + requestId + " target=" + profile.id + " hwnd=" + hwnd + " bytes=" + fileData.length + (blind ? " blind=true" : "") + (prompt ? " prompt=" + prompt.length : ""))
      if (profile.reply) {
        if (profile.reply.strategy === "workbuddy-local") {
          startLocalReplyWatch(requestId, "", {
            profile,
            baseline: job.workbuddyBaseline || after || preSnap,
            matchAnyUser: true,
            requireAttachment: true,
          })
        } else {
          const mode = profile.reply.strategy === "chatgpt-desktop" ? "image" : "text"
          startUiaReplyWatch(requestId, "", { profile, baseline: after || preSnap, mode })
        }
      } else {
        rememberDictationReply({ requestId, target: profile.id, targetName: profile.name, state: "error", error: "已发出，但" + profile.name + "的回复读不到（界面不暴露内容），请到电脑上看回复。", timeout: false, startedAt: Date.now() })
      }
    } catch (err) {
      const m = err && err.message ? err.message : String(err)
      if (stage === "paste") failDictReply(job, "不确定：文件可能未粘贴成功（" + m + "），未按发送。请先看电脑输入框。", false)
      else if (stage === "uia-verify") failDictReply(job, "不确定：文件可能已粘贴，但UIA未确认出现文件卡片，未按发送。请先看电脑输入框。", false)
      else failDictReply(job, "文件处理失败：" + m, false)
      console.error("[xiaoyi-voice-bridge] generic file attachment failed requestId=" + requestId, err)
    } finally {
      if (tmpDir) try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
    }
  }
  ctx.effect(() => {
    const requestHandler = async (req, res) => {
      try {
        const url = new URL(req.url ?? "/", "http://127.0.0.1:" + port)
        if (url.pathname.startsWith("/voice/") && !allowedVoicePaths.has(url.pathname)) {
          sendJson(res, 404, { ok: false, state: "error", code: "ROUTE_NOT_ALLOWED", error: "not found" })
          return
        }
        const requestStartedAt = Date.now()
        res.on("finish", () => recordRequestMetric(req.method || "", url.pathname, res.statusCode, Date.now() - requestStartedAt))
        if (url.pathname.startsWith("/voice/") && url.pathname !== "/voice/health") {
          const supplied = String(req.headers["x-xiaoyi-token"] || "")
          if (!tokenMatches(supplied, token)) {
            req.resume()
            sendJson(res, 401, { state: "error", error: "unauthorized" })
            return
          }
        }
        if (req.method === "GET" && url.pathname === "/voice/health") {
          if (url.searchParams.get("resolve") === "1") await resolveTargetSession()
          sendJson(res, 200, {
            ok: true,
            version: BRIDGE_VERSION,
            streamingVersion: 3,
            standalone,
            active: !!active,
            activeState: active ? active.state : null,
            liveStats,
            profiles: reg().profiles.length,
            runningDshTurns: [...runningDshTurns.values()].reduce((n, set) => n + set.size, 0),
            metrics: metricsView(),
          })
          return
        }
        if (req.method === "GET" && url.pathname === "/voice/targets") {
          let wins = []
          try { wins = await uia.windows() } catch {}
          const R = reg()
          const targets = []
          const seen = new Map()
          for (const w of wins) {
            if (!w || !w.hwnd) continue
            const c = classifyWindow(R, w)
            if (c.profile) {
              let entry = seen.get(c.profile.id)
              if (!entry) {
                entry = { id: c.profile.id, name: c.profile.name, verified: c.profile.verified, windows: [] }
                seen.set(c.profile.id, entry)
                targets.push(entry)
              }
              entry.windows.push({ hwnd: w.hwnd, exe: w.exe, title: w.title, foreground: !!w.foreground })
            }
          }
          const candidates = wins.filter(w => w && w.hwnd && classifyWindow(R, w).kind === "candidate")
            .map(w => ({ hwnd: w.hwnd, exe: w.exe, title: w.title, hint: "标题带 AI 品牌但未注册；可在 profiles.local.json 里加 profile" }))
          const fgWin = wins.find(w => w && w.foreground) || null
          const fgProfile = fgWin ? matchWindow(R, fgWin) : null
          sendJson(res, 200, {
            ok: true,
            targets,
            candidates,
            registeredNotRunning: R.profiles.filter(p => !seen.has(p.id)).map(p => ({ id: p.id, name: p.name, verified: p.verified })),
            foreground: fgWin ? {
              id: fgProfile ? fgProfile.id : "unknown",
              name: fgProfile ? fgProfile.name : null,
              verified: fgProfile ? fgProfile.verified : null,
              hwnd: fgWin.hwnd,
              exe: fgWin.exe,
              title: fgWin.title,
            } : null,
          })
          return
        }
        if (req.method === "POST" && url.pathname === "/voice/live/start") {
          const payload = await readJsonObject(req, res, true)
          if (!payload) return
          const t = await foregroundTarget()
          // 主按钮默认不进入听写；必须由手机端明确点击“实时听写”。
          // AI 对话窗口和检测结果不明确时都保持原对话流程，绝不静默写入普通输入框。
          if (!shouldStartLiveDictation(payload, t.profile)) {
            if (liveDictation) {
              try { await winInjector.syncEnd() } catch {}
              liveDictation = null
            }
            const stopped = { ok: true, live: false, reason: t.profile ? "ai_target" : "explicit_required" }
            if (t.profile) {
              stopped.target = t.profile.id
              stopped.targetName = t.profile.name
              stopped.targetVerified = t.profile.verified
            }
            sendJson(res, 200, stopped)
            return
          }
          if (liveDictation) {
            try { await winInjector.syncEnd() } catch {}
            liveDictation = null
          }
          try {
            await winInjector.syncStart()
            const requested = typeof payload.sessionId === "string" ? payload.sessionId : ""
            const sessionId = /^[A-Za-z0-9_-]{8,80}$/.test(requested) ? requested : crypto.randomUUID()
            liveDictation = { sessionId, startedAt: Date.now(), lastChars: 0 }
            sendJson(res, 200, { ok: true, live: true, sessionId, target: "editable", targetName: "电脑当前输入框" })
          } catch (error) {
            const code = error && typeof error.code === "string" ? error.code : "TARGET_NOT_EDITABLE"
            const status = Number.isInteger(error && error.status) ? error.status : 422
            sendJson(res, status, { ok: false, state: "error", code, error: error && error.message ? error.message : "电脑当前没有可写入的光标框。请先用鼠标点进一个输入框。" })
          }
          return
        }
        if (req.method === "POST" && url.pathname === "/voice/live/update") {
          const payload = await readJsonObject(req, res)
          if (!payload) return
          const sessionId = payload && typeof payload.sessionId === "string" ? payload.sessionId : ""
          const text = payload && typeof payload.text === "string" ? correctXiaoyiName(payload.text) : ""
          if (!liveDictation || liveDictation.sessionId !== sessionId) {
            sendJson(res, 409, { ok: false, state: "error", code: "SYNC_NOT_STARTED", error: "实时同步已失效，请重新点开始说话。" })
            return
          }
          if (isLiveTextTooLong(text)) {
            sendJson(res, 413, { ok: false, state: "error", code: "text_too_long", error: "实时听写内容过长，请分段，每次不超过 " + MAX_LIVE_TEXT_CHARS + " 字。" })
            return
          }
          const started = Date.now()
          try {
            await winInjector.syncUpdate(text)
            liveDictation.lastChars = text.length
            sendJson(res, 200, { ok: true, state: "synced", sessionId, chars: text.length, ms: Math.max(0, Date.now() - started) })
          } catch (error) {
            liveDictation = null
            const code = error && typeof error.code === "string" ? error.code : "INJECT_FAILED"
            const status = Number.isInteger(error && error.status) ? error.status : 503
            sendJson(res, status, { ok: false, state: "error", code, error: error && error.message ? error.message : "电脑实时写入失败，请检查光标后重试。" })
          }
          return
        }
        if (req.method === "POST" && url.pathname === "/voice/live/end") {
          const payload = await readJsonObject(req, res, true)
          if (!payload) return
          const sessionId = payload && typeof payload.sessionId === "string" ? payload.sessionId : ""
          let chars = 0
          if (liveDictation && liveDictation.sessionId === sessionId) chars = liveDictation.lastChars || 0
          try { await winInjector.syncEnd() } catch {}
          liveDictation = null
          sendJson(res, 200, { ok: true, state: "ended", chars })
          return
        }
        if (req.method === "POST" && url.pathname === "/voice/text") {
          const payload = await readJsonObject(req, res)
          if (!payload) return
          const text = correctXiaoyiName(typeof payload.text === "string" ? payload.text.trim() : "")
          if (!text) { sendJson(res, 400, { state: "error", error: "text 不能为空" }); return }
          const requestId = (typeof payload.requestId === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(payload.requestId)) ? payload.requestId : crypto.randomUUID()
          const dedupeKey = "text:" + requestId
          const dedupe = getHttpDedupe(dedupeKey, sha256Buffer(text))
          if (dedupe && dedupe.conflict) { sendJson(res, 409, { state: "error", error: "这个 requestId 已经用于另一段文字，请换一句再说。" }); return }
          if (dedupe) { sendJson(res, dedupe.status, dedupe.body); return }
          if (standalone) {
            sendJson(res, 404, { ok: false, state: "error", error: "此接口只由 DSH 桌面插件提供。" })
            return
          }
          if (active) {
            sendJson(res, 409, { state: "error", error: "上一条还在处理，请等它回答完再说话。" })
            return
          }
          const sessionId = await resolveTargetSession()
          if (active) {
            sendJson(res, 409, { state: "error", error: "上一条还在处理，请等它回答完再说话。" })
            return
          }
          if (!standalone && dshBusy(sessionId)) {
            sendJson(res, 409, { ok: false, state: "error", code: "DSH_BUSY", error: "DSH 正在回答或执行任务，请等这一轮结束再发送，避免把回复配错。" })
            return
          }
          const job = { requestId, text, sessionId, state: "pending", texts: [], turn: null, partial: "", attemptId: null, startedAt: Date.now() }
          remember(job)
          active = job
          armDshJobTimeout(job)
          try {
            requestMetrics.modelCalls++
            await ctx.sessionController.prompt({
              requestId,
              sessionId,
              mode: "queue",
              content: [{ type: "text", text }],
              clientTimeZone: "Asia/Shanghai",
            }, new AbortController().signal)
            console.log("[xiaoyi-voice-bridge] accepted " + requestId + " chars=" + text.length)
            const acceptedBody = { ok: true, state: "pending", requestId }
            rememberHttpDedupe(dedupeKey, sha256Buffer(text), 200, acceptedBody)
            sendJson(res, 200, acceptedBody)
          } catch (error) {
            job.state = "error"
            job.error = "接入会话失败：" + (error && error.message ? error.message : String(error))
            clearJobTimer(job)
            if (active === job) active = null
            console.error("[xiaoyi-voice-bridge] prompt failed", error)
            const failureBody = { state: "error", error: job.error }
            rememberHttpDedupe(dedupeKey, sha256Buffer(text), 500, failureBody)
            sendJson(res, 500, failureBody)
          }
          return
        }
        if (req.method === "POST" && url.pathname === "/voice/dictate") {
          const payload = await readJsonObject(req, res)
          if (!payload) return
          if (typeof payload.text === "string") payload.text = correctXiaoyiName(payload.text)
          // 先看后发：发送前先解析前台目标；需要基线的策略（qoder/baseline-diff）先取基线。
          let targetProfile = null
          let baseline = null
          let workbuddyBaseline = null
          if (payload && payload.autoSubmit === true) {
            const decision = await decideVoiceTarget(payload)
            const t = decision.target
            targetProfile = t.profile
            if (decision.kind === "reject") {
              sendJson(res, decision.status, decision.body)
              return
            }
            if (decision.kind === "dsh-proxy") {
              const forwarded = await requestDshPlugin("POST", "/voice/text", {
                text: payload.text,
                requestId: payload.requestId,
              }, 20000)
              const forwardedBody = forwarded.status >= 200 && forwarded.status < 300
                ? { ...forwarded.body, submitted: true, target: "dsh", targetName: "DSH / DeepSeek", targetVerified: true }
                : forwarded.body
              if (forwarded.status >= 200 && forwarded.status < 300) {
                requestMetrics.modelCalls++
                console.log("[xiaoyi-voice-bridge] proxied DSH desktop prompt requestId=" + String(payload.requestId || ""))
              }
              sendJson(res, forwarded.status, forwardedBody)
              return
            }
            // DSH 插件模式：前台是 DSH 时，直接把语音文字送进当前 DSH 会话，
            // 不依赖 DSH 输入框是否恰好保持键盘焦点。
            if (!standalone && targetProfile && targetProfile.id === "dsh") {
              const text = typeof payload.text === "string" ? payload.text.trim() : ""
              if (!text) { sendJson(res, 400, { ok: false, state: "error", code: "bad_request", error: "没有可发送的文字。" }); return }
              if (text.length > 2000) { sendJson(res, 400, { ok: false, state: "error", code: "bad_request", error: "这段有 " + text.length + " 字，最多 2000 字，请分句发送。" }); return }
              const requestId = (typeof payload.requestId === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(payload.requestId)) ? payload.requestId : crypto.randomUUID()
              const fingerprint = sha256Buffer(text)
              const dedupeKey = "dsh-dictate:" + requestId
              const dedupe = getHttpDedupe(dedupeKey, fingerprint)
              if (dedupe && dedupe.conflict) { sendJson(res, 409, { ok: false, state: "error", code: "request_conflict", error: "这个 requestId 已经用于另一段文字。" }); return }
              if (dedupe && dedupe.body) { sendJson(res, dedupe.status, dedupe.body); return }
              if (active) {
                sendJson(res, 409, { ok: false, state: "error", error: "上一条还在处理，请等它回答完再说话。" })
                return
              }
              const sessionId = await resolveTargetSession()
              if (active) {
                sendJson(res, 409, { ok: false, state: "error", error: "上一条还在处理，请等它回答完再说话。" })
                return
              }
              if (dshBusy(sessionId)) {
                sendJson(res, 409, { ok: false, state: "error", code: "DSH_BUSY", error: "DSH 正在回答或执行任务，请等这一轮结束再发送，避免把回复配错。" })
                return
              }
              const job = { requestId, text, sessionId, target: "dsh", targetName: targetProfile.name, state: "pending", texts: [], turn: null, partial: "", attemptId: null, startedAt: Date.now() }
              remember(job)
              rememberDictationReply(job)
              active = job
              armDshJobTimeout(job)
              try {
                requestMetrics.modelCalls++
                await ctx.sessionController.prompt({
                  requestId,
                  sessionId,
                  mode: "queue",
                  content: [{ type: "text", text }],
                  clientTimeZone: "Asia/Shanghai",
                }, new AbortController().signal)
                console.log("[xiaoyi-voice-bridge] accepted DSH dictate " + requestId + " chars=" + text.length)
                const acceptedBody = {
                  ok: true,
                  state: "pending",
                  requestId,
                  target: "dsh",
                  targetName: targetProfile.name,
                  targetVerified: targetProfile.verified === true,
                  submitted: true,
                  submitReason: phoneSubmitReason(targetProfile),
                }
                rememberHttpDedupe(dedupeKey, fingerprint, 200, acceptedBody)
                sendJson(res, 200, acceptedBody)
              } catch (error) {
                job.state = "error"
                job.error = "接入会话失败：" + (error && error.message ? error.message : String(error))
                clearJobTimer(job)
                if (active === job) active = null
                console.error("[xiaoyi-voice-bridge] DSH dictate prompt failed", error)
                const failureBody = { ok: false, state: "error", error: job.error }
                rememberHttpDedupe(dedupeKey, fingerprint, 500, failureBody)
                sendJson(res, 500, failureBody)
              }
              return
            }
            if (targetProfile && targetProfile.reply && targetProfile.reply.strategy === "chatgpt-desktop" && t.hwnd > 0) {
              const checkIdle = async () => {
                let snap = null
                try { snap = await uia.snapshot({ hwnd: t.hwnd }) } catch {}
                if (!snap || snap.ok !== true) {
                  sendJson(res, 503, { ok: false, state: "error", code: "TARGET_UI_UNAVAILABLE", error: "读不到 ChatGPT / Codex 界面，未写入。请确认窗口没有最小化后重试。" })
                  return false
                }
                if (isChatGptDesktopGenerating(snap)) {
                  sendJson(res, 409, {
                    ok: false,
                    state: "error",
                    code: "TARGET_BUSY",
                    error: "ChatGPT / Codex 正在回答或执行任务，请等它结束后再说，或切到 WorkBuddy / DeepSeek / 豆包。",
                  })
                  return false
                }
                baseline = snap
                return true
              }
              if (!(await checkIdle())) return
              // Codex 从“空闲”切到“正在思考”可能发生在两次 UIA 读取之间；发送前再确认一次。
              await replySleep(250)
              if (!(await checkIdle())) return
            }
            if (targetProfile && targetProfile.reply && (targetProfile.reply.strategy === "qoder" || targetProfile.reply.strategy === "baseline-diff") && t.hwnd > 0) {
              try { baseline = await uia.snapshot({ hwnd: t.hwnd }) } catch (err) { baseline = null }
              if (!baseline || baseline.ok !== true) {
                sendJson(res, 503, { ok: false, state: "error", code: "TARGET_UI_UNAVAILABLE", error: "读不到" + targetProfile.name + "界面，未写入电脑。" })
                return
              }
            }
            const localStrategy = targetProfile && targetProfile.reply ? targetProfile.reply.strategy : ""
            if (localStrategy === "workbuddy-local" || localStrategy === "orca-local") {
              workbuddyBaseline = localStrategy === "orca-local" ? snapshotOrcaSessions(resolveOrcaSessionDb(cfg)) : snapshotWorkbuddySessions(resolveWorkbuddyProjectsRoot(cfg))
              if (localStrategy === "orca-local" && !workbuddyBaseline) { sendJson(res, 503, { ok: false, state: "error", code: "ORCA_DB_UNAVAILABLE", error: "读不到 Orca 本地会话库，未发送。" }); return }
            }
          }
          const armedDsh = standalone ? null : armDshExpectation(payload)
          let outcome
          try { outcome = await dictation.dictation(payload) } catch (error) { cancelDshExpectation(armedDsh); throw error }
          const body = outcome.body || {}
          if (outcome.status >= 400 && targetProfile && targetProfile.reply && targetProfile.reply.strategy === "chatgpt-desktop" && body.code === "INJECT_FAILED") {
            for (let attempt = 0; attempt < 3; attempt++) {
              if (attempt > 0) await replySleep(180)
              try {
                const post = await uia.snapshot({ hwnd: t.hwnd })
                if (post && post.ok === true && isChatGptDesktopGenerating(post)) {
                  sendJson(res, 409, {
                    ok: false,
                    state: "error",
                    code: "TARGET_BUSY",
                    error: "ChatGPT / Codex 正好进入回答或执行状态，请等它结束后再发送。",
                  })
                  return
                }
              } catch {}
            }
          }
          const success = outcome.status >= 200 && outcome.status < 300 && body.ok === true && body.submitted === true
          if (success) requestMetrics.modelCalls++
          // 注入器返回的 submitReason 现在是 profile id（或 not_chat_window / focus_changed 等）。
          const rawReason = typeof body.submitReason === "string" ? body.submitReason : ""
          const profile = reg().byId.get(rawReason) || null
          if (armedDsh) {
            if (success && profile && profile.id === "dsh") beginDshTimeout(armedDsh)
            else cancelDshExpectation(armedDsh)
          }
          if (success && profile && profile.channel === "uia" && profile.reply) {
            const requestId = String(body.requestId || payload.requestId || "")
            if (requestId) {
              if (profile.reply.strategy === "workbuddy-local" || profile.reply.strategy === "orca-local") {
                startLocalReplyWatch(requestId, payload.text, { profile, baseline: workbuddyBaseline })
              } else {
                startUiaReplyWatch(requestId, payload.text, { profile, baseline, mode: "text" })
              }
            }
          }
          if (success && profile && profile.channel === "uia" && !profile.reply) {
            // 已发出但读不到回复的应用（如 WorkBuddy 界面不暴露 UIA 内容）：给手机一个明确的即时报错，不傻等
            const requestId = String(body.requestId || payload.requestId || "")
            if (requestId) rememberDictationReply({ requestId, target: profile.id, targetName: profile.name, state: "error", error: "已发出，但" + profile.name + "的回复读不到（界面不暴露内容），请到电脑上看回复。", timeout: false, startedAt: Date.now() })
          }
          if (success && profile && profile.id === "dsh" && standalone) {
            const requestId = String(body.requestId || payload.requestId || "")
            if (requestId) rememberDictationReply({ requestId, target: "dsh", targetName: "DSH", state: "error", error: "便携桥没有 DSH 会话通道，收不到 DSH 的回复。请改用 Qoder CN/元宝/网页版 AI 对话。", timeout: false, startedAt: Date.now() })
          }
          const respBody = { ...body }
          if (profile) {
            respBody.target = profile.id
            respBody.targetName = profile.name
            respBody.targetVerified = profile.verified
            respBody.submitReason = phoneSubmitReason(profile)
          }
          sendJson(res, outcome.status, respBody)
          return
        }
        if (req.method === "GET" && url.pathname === "/voice/dictate/reply") {
          const requestId = url.searchParams.get("requestId") || ""
          const dictJob = dictationReplyJobs.get(requestId)
          if (dictJob) { sendJson(res, 200, dictationReplyView(dictJob)); return }
          const legacyJob = jobs.get(requestId)
          if (!legacyJob && dshDesktopProxyEnabled) {
            const forwarded = await requestDshPlugin("GET", "/voice/dictate/reply?requestId=" + encodeURIComponent(requestId), null, 12000)
            sendJson(res, forwarded.status, forwarded.body)
            return
          }
          if (!legacyJob) { sendJson(res, 404, { ok: false, state: "error", error: "unknown requestId" }); return }
          const base = { ok: true, requestId, target: "dsh", targetName: "DSH / DeepSeek" }
          const extra = { progressAt: legacyJob.progressAt || legacyJob.startedAt, speechSegments: speechSegments(cleanReplyForDisplay(legacyJob.speechText || legacyJob.partial || legacyJob.reply || ""), legacyJob.state === "done") }
          if (legacyJob.state === "done") sendJson(res, 200, { ...base, ...extra, state: "done", reply: cleanReplyForDisplay(legacyJob.reply), reason: legacyJob.reason ?? null })
          else if (legacyJob.state === "error") sendJson(res, 200, { ...base, ok: false, state: legacyJob.timeout ? "timeout" : "error", error: legacyJob.error || "读取回复失败" })
          else if (legacyJob.partial) {
            const partial = cleanReplyForDisplay(legacyJob.partial)
            sendJson(res, 200, { ...base, ...extra, state: "partial", text: partial, partial })
          }
          else sendJson(res, 200, { ...base, ...extra, state: "waiting" })
          return
        }
        if (req.method === "POST" && url.pathname === "/voice/image") {
          // 先把照片数据收完再检查目标：提前响应会掐断手机的上传（Broken pipe），
          // 手机端就看不到真正的错误提示。
          const cameraRaw = String(url.searchParams.get("camera") || "back")
          const cameraFacing = cameraRaw === "front" ? "front" : "back"
          const imagePrompt = normalizeImagePrompt(url.searchParams.get("prompt") || "")
          let jpeg
          try {
            jpeg = await readBinaryBody(req, MAX_PHOTO_BODY)
          } catch (error) {
            sendJson(res, 413, { state: "error", error: "照片太大或上传失败" })
            return
          }
          if (!jpeg || jpeg.length < 100 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
            sendJson(res, 400, { state: "error", error: "照片不是有效的 JPEG" })
            return
          }
          const t = await foregroundTarget()
          if (!t.profile || !t.profile.attachments || t.profile.attachments.image !== true) {
            sendJson(res, 409, { ok: false, state: "error", code: "ATTACHMENT_TARGET_UNSUPPORTED", error: "当前窗口暂不支持图片。请在电脑上切到“豆包工作”、DSH 插件模式、WorkBuddy 桌面端或 ChatGPT/Codex 桌面端后再拍。" })
            return
          }
          const requestId = (typeof url.searchParams.get("requestId") === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(url.searchParams.get("requestId"))) ? url.searchParams.get("requestId") : crypto.randomUUID()
          if (t.profile.id === "doubao") {
            if (dictationReplyJobs.has(requestId)) { sendJson(res, 409, { ok: false, state: "error", error: "重复的 requestId" }); return }
            const busyJob = uiaActiveJobs.get(t.profile.id)
            if (busyJob && busyJob.state === "pending") { sendJson(res, 409, { ok: false, state: "error", code: "doubao_image_busy", error: "豆包上一条还在处理，请等它完成再拍。" }); return }
            let preSnap = null
            try { preSnap = await uia.snapshot({ titleContains: t.profile.match.titleContains }) } catch (err) { preSnap = null }
            if (!preSnap || preSnap.ok !== true) { sendJson(res, 503, { ok: false, state: "error", code: "doubao_uia_unavailable", error: "读不到豆包界面，未发送。" }); return }
            if (!doubaoFocusedSnapshotOk(preSnap)) { sendJson(res, 409, { ok: false, state: "error", code: "DOUBAO_INPUT_NOT_FOCUSED", error: "请先点进豆包输入框，未发送。" }); return }
            const ijob = { requestId, target: "doubao", targetName: "豆包", state: "pending", partial: "", reply: "", error: "", timeout: false, startedAt: Date.now(), hwnd: preSnap.hwnd }
            rememberDictationReply(ijob)
            sendJson(res, 200, { ok: true, state: "pending", requestId, target: "doubao" })
            void runDoubaoImageAttachment(ijob, jpeg, requestId, preSnap, imagePrompt)
            return
          }
          if (t.profile.channel === "uia") {
            // 通用图片流程（元宝等未实测 profile）
            if (dictationReplyJobs.has(requestId)) { sendJson(res, 409, { ok: false, state: "error", error: "重复的 requestId" }); return }
            const busyJob = uiaActiveJobs.get(t.profile.id)
            if (busyJob && busyJob.state === "pending") { sendJson(res, 409, { ok: false, state: "error", code: "image_busy", error: "上一条还在处理，请等它完成再拍。" }); return }
            let preSnap = null
            try { preSnap = await uia.snapshot({ hwnd: t.hwnd }) } catch (err) { preSnap = null }
            if (!preSnap || preSnap.ok !== true) { sendJson(res, 503, { ok: false, state: "error", code: "uia_unavailable", error: "读不到" + t.profile.name + "界面，未发送。" }); return }
            if (t.profile.reply && t.profile.reply.strategy === "chatgpt-desktop" && isChatGptDesktopGenerating(preSnap)) {
              sendJson(res, 409, { ok: false, state: "error", code: "TARGET_BUSY", error: "ChatGPT / Codex 正在回答或执行任务，请等它结束后再拍。" })
              return
            }
            const wbBaseline = (t.profile.reply && t.profile.reply.strategy === "workbuddy-local") ? snapshotWorkbuddySessions(resolveWorkbuddyProjectsRoot(cfg)) : null
            const gj = { requestId, target: t.profile.id, targetName: t.profile.name, state: "pending", partial: "", reply: "", error: "", timeout: false, startedAt: Date.now(), hwnd: preSnap.hwnd, workbuddyBaseline: wbBaseline }
            rememberDictationReply(gj)
            sendJson(res, 200, { ok: true, state: "pending", requestId, target: t.profile.id })
            void runGenericImageAttachment(gj, jpeg, requestId, preSnap, t.profile, imagePrompt)
            return
          }
          if (standalone) {
            sendJson(res, 409, { ok: false, state: "error", code: "STANDALONE_UNSUPPORTED", error: "独立模式当前支持语音/文字对话；图片请使用 DSH 插件或支持 UIA 的 AI 窗口。" })
            return
          }
          const imageDedupeKey = "image:" + requestId
          const imageFingerprint = sha256Buffer(jpeg)
          const imageDedupe = getHttpDedupe(imageDedupeKey, imageFingerprint)
          if (imageDedupe && imageDedupe.conflict) { sendJson(res, 409, { state: "error", error: "这个 requestId 已经用于另一张照片。" }); return }
          if (imageDedupe) { sendJson(res, imageDedupe.status, imageDedupe.body); return }
          const sessionId = await resolveTargetSession()
          if (active) { sendJson(res, 409, { state: "error", error: "上一条还在处理，请等它回答完再拍。" }); return }
          if (!standalone && dshBusy(sessionId)) { sendJson(res, 409, { ok: false, state: "error", code: "DSH_BUSY", error: "DSH 正在回答或执行任务，请等结束后再发照片，避免错拿上一轮回复。" }); return }
          try {
            const photoDir = path.join(attachmentRoot, "photos")
            fs.mkdirSync(photoDir, { recursive: true })
            const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "")
            const photoPath = path.join(photoDir, "photo-" + stamp + "-" + cameraFacing + "-" + crypto.randomBytes(2).toString("hex") + ".jpg")
            fs.writeFileSync(photoPath, jpeg)
            console.log("[xiaoyi-voice-bridge] photo saved " + photoPath + " bytes=" + jpeg.length)
            const job = { requestId, text: "[手机照片]", sessionId, state: "pending", texts: [], turn: null, partial: "", attemptId: null, startedAt: Date.now(), cleanupPaths: [photoPath] }
            remember(job)
            active = job
            armDshJobTimeout(job)
            const modelText = buildDshAttachmentPrompt(photoPath, true, imagePrompt)
            try {
              await ctx.sessionController.prompt({
                requestId,
                sessionId,
                mode: "queue",
                content: [{ type: "text", text: modelText }],
                clientTimeZone: "Asia/Shanghai",
              }, new AbortController().signal)
              console.log("[xiaoyi-voice-bridge] accepted " + requestId + " photo bytes=" + jpeg.length)
              const acceptedBody = { ok: true, state: "pending", requestId, photoPath }
              rememberHttpDedupe(imageDedupeKey, imageFingerprint, 200, acceptedBody)
              sendJson(res, 200, acceptedBody)
            } catch (error) {
              job.state = "error"
              job.error = "接入会话失败：" + (error && error.message ? error.message : String(error))
              clearJobTimer(job)
              cleanupJobFiles(job)
              if (active === job) active = null
              console.error("[xiaoyi-voice-bridge] photo prompt failed", error)
              const failureBody = { state: "error", error: job.error }
              rememberHttpDedupe(imageDedupeKey, imageFingerprint, 500, failureBody)
              sendJson(res, 500, failureBody)
            }
          } catch (error) {
            console.error("[xiaoyi-voice-bridge] photo save failed", error)
            sendJson(res, 500, { state: "error", error: "保存照片失败" })
          }
          return
        }
        if (req.method === "POST" && url.pathname === "/voice/file") {
          // 同 /voice/image：先收完文件数据再检查目标，避免掐断手机上传。
          const rawName = String(url.searchParams.get("filename") || "file.bin")
          const safeName = path.basename(rawName).replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").slice(0, 100) || "file.bin"
          const filePrompt = normalizeImagePrompt(url.searchParams.get("prompt") || "")
          let fileData
          try { fileData = await readBinaryBody(req, MAX_FILE_BODY) } catch (error) { sendJson(res, 413, { state: "error", error: "文件太大或上传失败" }); return }
          if (!fileData || fileData.length === 0) { sendJson(res, 400, { state: "error", error: "空文件" }); return }
          const t = await foregroundTarget()
          if (!t.profile || !t.profile.attachments || t.profile.attachments.file !== true) {
            sendJson(res, 409, { ok: false, state: "error", code: "ATTACHMENT_TARGET_UNSUPPORTED", error: "当前窗口暂不支持文件。请在电脑上切到“豆包工作”、DSH 插件模式、WorkBuddy 桌面端或 ChatGPT/Codex 桌面端后再传。" })
            return
          }
          const requestId = (typeof url.searchParams.get("requestId") === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(url.searchParams.get("requestId"))) ? url.searchParams.get("requestId") : crypto.randomUUID()
          if (t.profile.id === "doubao") {
            if (dictationReplyJobs.has(requestId)) { sendJson(res, 409, { ok: false, state: "error", error: "重复的 requestId" }); return }
            const busyJob = uiaActiveJobs.get(t.profile.id)
            if (busyJob && busyJob.state === "pending") { sendJson(res, 409, { ok: false, state: "error", code: "doubao_file_busy", error: "豆包上一条还在处理，请等它完成再传。" }); return }
            let preSnap = null
            try { preSnap = await uia.snapshot({ titleContains: t.profile.match.titleContains }) } catch (err) { preSnap = null }
            if (!preSnap || preSnap.ok !== true) { sendJson(res, 503, { ok: false, state: "error", code: "doubao_uia_unavailable", error: "读不到豆包界面，未发送。" }); return }
            if (!doubaoFocusedSnapshotOk(preSnap)) { sendJson(res, 409, { ok: false, state: "error", code: "DOUBAO_INPUT_NOT_FOCUSED", error: "请先点进豆包输入框，未发送。" }); return }
            const fjob = { requestId, target: "doubao", targetName: "豆包", state: "pending", partial: "", reply: "", error: "", timeout: false, startedAt: Date.now(), hwnd: preSnap.hwnd }
            rememberDictationReply(fjob)
            sendJson(res, 200, { ok: true, state: "pending", requestId, target: "doubao" })
            void runDoubaoFileAttachment(fjob, fileData, requestId, safeName, preSnap, filePrompt)
            return
          }
          if (t.profile.channel === "uia") {
            // 通用文件流程（元宝等未实测 profile）
            if (dictationReplyJobs.has(requestId)) { sendJson(res, 409, { ok: false, state: "error", error: "重复的 requestId" }); return }
            const busyJob = uiaActiveJobs.get(t.profile.id)
            if (busyJob && busyJob.state === "pending") { sendJson(res, 409, { ok: false, state: "error", code: "file_busy", error: "上一条还在处理，请等它完成再传。" }); return }
            let preSnap = null
            try { preSnap = await uia.snapshot({ hwnd: t.hwnd }) } catch (err) { preSnap = null }
            if (!preSnap || preSnap.ok !== true) { sendJson(res, 503, { ok: false, state: "error", code: "uia_unavailable", error: "读不到" + t.profile.name + "界面，未发送。" }); return }
            if (t.profile.reply && t.profile.reply.strategy === "chatgpt-desktop" && isChatGptDesktopGenerating(preSnap)) {
              sendJson(res, 409, { ok: false, state: "error", code: "TARGET_BUSY", error: "ChatGPT / Codex 正在回答或执行任务，请等它结束后再传。" })
              return
            }
            const wbBaseline = (t.profile.reply && t.profile.reply.strategy === "workbuddy-local") ? snapshotWorkbuddySessions(resolveWorkbuddyProjectsRoot(cfg)) : null
            const gj = { requestId, target: t.profile.id, targetName: t.profile.name, state: "pending", partial: "", reply: "", error: "", timeout: false, startedAt: Date.now(), hwnd: preSnap.hwnd, workbuddyBaseline: wbBaseline }
            rememberDictationReply(gj)
            sendJson(res, 200, { ok: true, state: "pending", requestId, target: t.profile.id })
            void runGenericFileAttachment(gj, fileData, requestId, safeName, preSnap, t.profile, filePrompt)
            return
          }
          if (standalone) {
            sendJson(res, 409, { ok: false, state: "error", code: "STANDALONE_UNSUPPORTED", error: "独立模式当前支持语音/文字对话；文件请使用 DSH 插件或支持 UIA 的 AI 窗口。" })
            return
          }
          const fileDedupeKey = "file:" + requestId
          const fileFingerprint = sha256Buffer(Buffer.from(safeName + "\u0000", "utf8")) + ":" + sha256Buffer(fileData)
          const fileDedupe = getHttpDedupe(fileDedupeKey, fileFingerprint)
          if (fileDedupe && fileDedupe.conflict) { sendJson(res, 409, { state: "error", error: "这个 requestId 已经用于另一个文件。" }); return }
          if (fileDedupe) { sendJson(res, fileDedupe.status, fileDedupe.body); return }
          const sessionId = await resolveTargetSession()
          if (active) { sendJson(res, 409, { state: "error", error: "上一条还在处理，请等它回答完再传。" }); return }
          if (!standalone && dshBusy(sessionId)) { sendJson(res, 409, { ok: false, state: "error", code: "DSH_BUSY", error: "DSH 正在回答或执行任务，请等结束后再发文件，避免错拿上一轮回复。" }); return }
          try {
            const fileDir = path.join(attachmentRoot, "files")
            fs.mkdirSync(fileDir, { recursive: true })
            const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "")
            const filePath = path.join(fileDir, stamp + "-" + crypto.randomBytes(2).toString("hex") + "-" + safeName)
            fs.writeFileSync(filePath, fileData)
            console.log("[xiaoyi-voice-bridge] file saved " + filePath + " bytes=" + fileData.length)
            const job = { requestId, text: "[手机文件]", sessionId, state: "pending", texts: [], turn: null, partial: "", attemptId: null, startedAt: Date.now(), cleanupPaths: [filePath] }
            remember(job); active = job
            armDshJobTimeout(job)
            const ext = path.extname(safeName).toLowerCase()
            const isImage = [".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".heic", ".heif"].includes(ext)
            const modelText = buildDshAttachmentPrompt(filePath, isImage, filePrompt)
            try {
              await ctx.sessionController.prompt({ requestId, sessionId, mode: "queue", content: [{ type: "text", text: modelText }], clientTimeZone: "Asia/Shanghai" }, new AbortController().signal)
              console.log("[xiaoyi-voice-bridge] accepted " + requestId + " file bytes=" + fileData.length)
              const acceptedBody = { ok: true, state: "pending", requestId, filePath }
              rememberHttpDedupe(fileDedupeKey, fileFingerprint, 200, acceptedBody)
              sendJson(res, 200, acceptedBody)
            } catch (error) {
              job.state = "error"; job.error = "接入会话失败：" + (error && error.message ? error.message : String(error)); clearJobTimer(job); cleanupJobFiles(job); if (active === job) active = null
              const failureBody = { state: "error", error: job.error }
              rememberHttpDedupe(fileDedupeKey, fileFingerprint, 500, failureBody)
              sendJson(res, 500, failureBody)
            }
          } catch (error) { console.error("[xiaoyi-voice-bridge] file save failed", error); sendJson(res, 500, { state: "error", error: "保存文件失败" }) }
          return
        }
        sendJson(res, 404, { state: "error", error: "not found" })
      } catch (error) {
        console.error("[xiaoyi-voice-bridge] http error", error)
        try { sendJson(res, 500, { state: "error", error: "bridge internal error" }) } catch {}
      }
    }
    const server = tlsOptions ? https.createServer(tlsOptions, requestHandler) : http.createServer(requestHandler)
    cfg.networkRuntime?.attach(server)
    server.requestTimeout = 60000
    server.headersTimeout = 10000
    server.on("error", (error) => console.error("[xiaoyi-voice-bridge] server error", error))
    server.listen(port, host, () => {
      console.log("[xiaoyi-voice-bridge] listening on " + (tlsOptions ? "https://" : "http://") + host + ":" + port + " — follows current foreground target（注册表 " + reg().profiles.length + " 个 AI 应用）")
      winInjector.warmup()
    })
    return () => new Promise((resolve) => {
      replyRelayClosed = true
      clearInterval(attachmentSweepTimer)
      if (dshExpectation && dshExpectation.timer) clearTimeout(dshExpectation.timer)
      dshExpectation = null
      for (const job of jobs.values()) { clearJobTimer(job); cleanupJobFiles(job) }
      httpDedupe.clear()
      runningDshTurns.clear()
      liveDictation = null
      try { if (typeof server.closeAllConnections === "function") server.closeAllConnections() } catch {}
      dictation.dispose()
      cfg.networkRuntime?.dispose()
      server.close(() => resolve())
    })
  })
}
