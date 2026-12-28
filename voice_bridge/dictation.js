// Xiaoyi dictation (听写电脑) support: text-only bridge service + Windows SendInput helper.
// This module is deliberately independent of DSH session code. It never calls
// sessionController, never touches jobs/active and never persists dictation text.
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

export const MAX_DICTATION_CHARS = 2000
const REQUEST_ID = /^[A-Za-z0-9_-]{8,80}$/
const DEDUPE_TTL_MS = 120000
const DEDUPE_MAX = 32

function errorResult(status, code, error, extra = {}) {
  return { status, body: { ok: false, state: "error", code, error, ...extra } }
}
function sha256(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex")
}
function newlineCount(text) {
  return (text.match(/\r\n|\r|\n/g) || []).length
}
function injectorError(code, message, status = 503, extra = {}) {
  const e = new Error(message)
  e.code = code
  e.status = status
  Object.assign(e, extra)
  return e
}

/**
 * Create the dictation request service. One request = one injection. The phone
 * generates a fresh requestId per utterance; re-sending the same id (and same
 * text digest) returns the cached result without typing again.
 *
 * opts.inject(text) must resolve {ok:true, chars, newlines}. It must reject
 * with an Error carrying .code and optional .status/.partial/.uncertain.
 */
export function createDictationService(opts = {}) {
  if (typeof opts.inject !== "function") throw new TypeError("dictation: inject(text) is required")
  const inject = opts.inject
  const now = opts.now ?? Date.now
  const log = opts.log ?? ((line) => console.log(line))
  const maxChars = opts.maxChars ?? MAX_DICTATION_CHARS
  const ttlMs = opts.ttlMs ?? DEDUPE_TTL_MS
  const maxDedupe = opts.maxDedupe ?? DEDUPE_MAX
  const completed = new Map()
  let busy = false

  function prune() {
    const t = now()
    for (const [requestId, entry] of completed) {
      if (entry.expiresAt <= t) completed.delete(requestId)
    }
    while (completed.size > maxDedupe) completed.delete(completed.keys().next().value)
  }

  async function dictation(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return errorResult(400, "bad_request", "请求必须是 JSON 对象。")
    }
    const requestId = typeof payload.requestId === "string" ? payload.requestId : ""
    if (!REQUEST_ID.test(requestId)) {
      return errorResult(400, "bad_request", "requestId 需为8-80位字母数字、下划线或减号。")
    }
    const text = typeof payload.text === "string" ? payload.text : ""
    const autoSubmit = payload.autoSubmit === true
    if (text.trim().length === 0) return errorResult(400, "bad_request", "没有听到可听写的文字。")
    if (text.length > maxChars) {
      return errorResult(400, "text_too_long", "这段听写太长（" + text.length + " 字，最多 " + maxChars + " 字）；请分句说。")
    }
    const fingerprint = sha256(text)
    prune()
    const prior = completed.get(requestId)
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        return errorResult(409, "request_conflict", "这个 requestId 已经用于另一段文字，请换一句再说。")
      }
      log("[xiaoyi-voice-bridge] dictation " + requestId + " duplicate requestId -> cached result (no reinjection)")
      return prior.result
    }
    if (busy) return errorResult(409, "dictation_busy", "上一条听写还在送进电脑，等它结束再说。")

    busy = true
    const started = now()
    let result
    try {
      const r = await inject(text, { autoSubmit })
      if (r && r.ok === false) throw injectorError(r.code || "INJECT_FAILED", "电脑没有写入文字，请检查光标后再说。")
      const chars = r && typeof r.chars === "number" ? r.chars : text.length
      const submitted = autoSubmit && r && r.submitted === true
      const submitReason = (r && typeof r.submitReason === "string" && r.submitReason) ? r.submitReason : (autoSubmit ? "not_submitted" : "auto_submit_off")
      result = { status: 200, body: { ok: true, state: "injected", requestId, chars, newlines: newlineCount(text), ms: Math.max(0, now() - started), submitted, submitReason } }
    } catch (e) {
      const code = e && typeof e.code === "string" ? e.code : "INJECT_FAILED"
      const status = Number.isInteger(e && e.status) ? e.status : 503
      const extra = {}
      if (e && e.partial) extra.partial = true
      if (e && e.uncertain) extra.uncertain = true
      if (e && e.detail) extra.detail = e.detail
      result = errorResult(status, code, e && e.message ? e.message : "电脑没有写入文字，请检查光标后再说。", extra)
    } finally {
      busy = false
    }
    completed.set(requestId, { fingerprint, result, expiresAt: now() + ttlMs })
    prune()
    const tail = result.body.ok ? "" : " code=" + result.body.code
    log("[xiaoyi-voice-bridge] dictation " + requestId + " status=" + result.status + " chars=" + text.length + " ms=" + Math.max(0, now() - started) + tail)
    if (autoSubmit) log("[xiaoyi-voice-bridge] dictation auto-submit " + requestId + " submitted=" + (result.body.submitted === true) + " reason=" + (result.body.submitReason || "none"))
    return result
  }

  return { dictation, dispose: () => { if (typeof opts.dispose === "function") opts.dispose() } }
}

// ---------------------------------------------------------------------------
// Windows SendInput injector (persistent hidden PowerShell helper over an
// ASCII tab protocol; text is base64 UTF-8 and is never written to disk/log).
// ---------------------------------------------------------------------------

const ERROR_TEXT = {
  NO_FOREGROUND: [422, "电脑当前没有可写入的前台窗口。请先用鼠标点进一个可编辑输入框。"],
  SELF_FOREGROUND: [422, "电脑当前前台不是可写入的窗口；请用鼠标点进一个文本框再说。"],
  TARGET_NOT_EDITABLE: [422, "没检测到可编辑文本框，请先点进一个输入框再说。"],
  CHAT_MULTILINE_REFUSED: [422, "聊天窗口里的草稿含换行，未写入任何文字。请改成单行再发送，或改用记事本/WPS等文本编辑器。"],
  MODIFIER_DOWN: [422, "请松开 Shift/Ctrl/Alt/Win 键再说。"],
  FOREGROUND_CHANGED: [409, "前台窗口变了，已停止写入；请检查光标后再重说（不会自动重试）。"],
  SYNC_TARGET_CHANGED: [409, "实时同步的光标框变了，已停止同步；请重新点好电脑输入框再开始。"],
  SYNC_NOT_STARTED: [409, "实时同步尚未开始或已失效，请重新点开始说话。"],
  UIPI_DENIED: [403, "这个窗口权限更高，不能写入。请切到普通窗口的输入框再试。"],
  INJECT_FAILED: [503, "Windows 拒绝了这次文字注入；请确认焦点在可编辑输入框后再试。"],
  INJECT_TIMEOUT: [504, "电脑没有在时限内确认完成；可能已经写了一半，先看光标，不要马上重说。"],
  INJECTOR_DOWN: [503, "文字注入助手没有启动或已退出；请再试一次，或切回聊天再开听写。"],
  NOT_WINDOWS: [501, "听写文字注入只支持 Windows 电脑。"]
}

function workerError(code, sentChars = 0, detail = "") {
  const entry = ERROR_TEXT[code] || ERROR_TEXT.INJECT_FAILED
  const partial = sentChars > 0
  const uncertain = partial || code === "INJECT_TIMEOUT" || code === "INJECTOR_DOWN"
  const err = injectorError(code, entry[1], entry[0], { partial, uncertain })
  if (detail) err.detail = String(detail).slice(0, 2000)
  return err
}

/**
 * Factory for the Windows-only injector worker. Exported so tests can stub or
 * inspect it. Production callers simply use inject(text) and warmup().
 */
export function syncUpdateTimeoutMs(text, baseTimeoutMs = 12000) {
  const len = String(text ?? "").length
  const base = Number(baseTimeoutMs) || 12000
  // 注入器每字 5ms、退格每字 8ms；按 1000 字上限留足余量，避免长文本写入提前超时。
  return Math.max(base, 5000 + Math.min(len, 1000) * 14)
}

export function createWinInjector(opts = {}) {
  const platform = opts.platform ?? process.platform
  const timeoutMs = opts.timeoutMs ?? 12000
  const scriptPath = opts.scriptPath ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "win_injector.ps1")
  const blockPid = opts.blockPid ?? process.pid
  const spawnImpl = opts.spawnImpl ?? spawn
  const log = opts.log ?? (() => {})
  let child = null
  let buf = ""
  let nextId = 1
  let disposed = false
  let stderrTail = ""
  const pending = new Map()

  function rejectPending(code) {
    for (const [id, p] of pending) {
      clearTimeout(p.timer)
      pending.delete(id)
      p.reject(workerError(code))
    }
  }

  function stopChild(code) {
    const c = child
    child = null
    if (c) { try { c.kill() } catch {} }
    rejectPending(code)
  }

  function onLine(raw) {
    const line = raw.replace(/\r$/, "")
    if (!line) return
    const parts = line.split("\t")
    const id = parts.shift()
    const p = pending.get(id)
    if (!p) return
    pending.delete(id)
    clearTimeout(p.timer)
    if (parts[0] === "KIND") {
      p.resolve({ ok: true, kind: parts[1] || "" })
    } else if (parts[0] === "OK") {
      p.resolve({ ok: true, chars: Number(parts[1]) || 0, newlines: Number(parts[2]) || 0, submitted: parts[3] === "1" || parts[3] === "true", submitReason: parts[4] || "" })
    } else if (parts[0] === "ERR") {
      const sent = Number(parts[2]) || 0
      p.reject(workerError(parts[1] || "INJECT_FAILED", sent, parts[3] || ""))
    } else {
      p.reject(workerError("INJECT_FAILED"))
    }
  }

  const profilesPath = opts.profilesPath ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "profiles.json")
  let loadedStamp = ""
  function currentStamp() {
    try {
      const a = fs.statSync(scriptPath).mtimeMs
      const b = fs.existsSync(profilesPath) ? fs.statSync(profilesPath).mtimeMs : 0
      return String(a) + ":" + String(b)
    } catch (e) { return "" }
  }

  function ensureChild() {
    const stamp = currentStamp()
    if (child && child.exitCode === null && !child.killed) {
      // 脚本或注册表文件被更新：自动重启注入器加载新版（改文件不用再手动重启桥）
      if (!stamp || stamp === loadedStamp) return child
      const old = child
      child = null
      buf = ""
      try { old.kill() } catch (e) {}
    }
    const ps = opts.powershellPath ?? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    const args = ["-NoProfile", "-NonInteractive", "-NoLogo", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", scriptPath, "-BlockPid", String(blockPid), "-ProfilesPath", profilesPath]
    const c = spawnImpl(ps, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"], windowsVerbatimArguments: false })
    child = c
    loadedStamp = stamp
    c.stdout.setEncoding("utf8")
    c.stdout.on("data", (chunk) => {
      buf += chunk
      let i
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        onLine(line)
      }
    })
    c.stderr.on("data", (chunk) => { stderrTail = (stderrTail + chunk.toString("utf8")).slice(-2000); log("[xiaoyi-voice-bridge] injector stderr bytes=" + chunk.length) })
    c.stdin.on("error", () => {})
    c.on("error", () => { if (child === c) stopChild("INJECTOR_DOWN") })
    c.on("exit", () => { if (child === c) stopChild("INJECTOR_DOWN") })
    // Closing stdin lets the helper exit cleanly.
    return c
  }

  function warmup() {
    if (disposed) return
    if (platform !== "win32") return
    try { ensureChild() } catch (e) { log("[xiaoyi-voice-bridge] injector spawn failed: " + (e && e.message ? e.message : e)) }
  }

  function inject(text, options = {}) {
    if (platform !== "win32") return Promise.reject(workerError("NOT_WINDOWS"))
    return new Promise((resolve, reject) => {
      if (disposed) return reject(workerError("INJECTOR_DOWN"))
      let c
      try { c = ensureChild() } catch (e) { return reject(workerError("INJECTOR_DOWN")) }
      const id = String(nextId++)
      const timer = setTimeout(() => {
        if (!pending.has(id)) return
        pending.delete(id)
        reject(workerError("INJECT_TIMEOUT"))
        if (child === c) stopChild("INJECTOR_DOWN") // do not double reject: pending was removed
      }, timeoutMs)
      if (timer.unref) timer.unref()
      pending.set(id, { resolve, reject, timer })
      const b64 = Buffer.from(text, "utf8").toString("base64")
      const autoSubmit = options && options.autoSubmit === true
      try { c.stdin.write(id + "\t" + b64 + "\t" + (autoSubmit ? "1" : "0") + "\n") } catch (e) { clearTimeout(timer); pending.delete(id); reject(workerError("INJECTOR_DOWN")) }
    })
  }

  // Lightweight read-only foreground probe used by attachment-route guards.
  // Never injects; returns the same exact matcher kind as Get-ChatWindowKind.
  function foregroundKind() {
    if (platform !== "win32") return Promise.resolve("")
    return new Promise((resolve) => {
      if (disposed) return resolve("")
      let c
      try { c = ensureChild() } catch (err) { return resolve("") }
      const id = String(nextId++)
      const timer = setTimeout(() => {
        if (!pending.has(id)) return
        pending.delete(id)
        resolve("")
      }, 2000)
      if (timer.unref) timer.unref()
      pending.set(id, { resolve: (v) => resolve(v && v.ok ? String(v.kind || "") : ""), reject: () => resolve(""), timer })
      try { c.stdin.write(id + "\t__foreground_kind__\n") } catch (err) { clearTimeout(timer); pending.delete(id); resolve("") }
    })
  }

  function sendSpecial(command, fields, timeout) {
    if (platform !== "win32") return Promise.reject(workerError("NOT_WINDOWS"))
    return new Promise((resolve, reject) => {
      if (disposed) return reject(workerError("INJECTOR_DOWN"))
      let c
      try { c = ensureChild() } catch (err) { return reject(workerError("INJECTOR_DOWN")) }
      const id = String(nextId++)
      const ms = timeout ?? timeoutMs
      const timer = setTimeout(() => {
        if (!pending.has(id)) return
        pending.delete(id)
        reject(workerError("INJECT_TIMEOUT"))
        if (child === c) stopChild("INJECTOR_DOWN")
      }, ms)
      if (timer.unref) timer.unref()
      pending.set(id, { resolve, reject, timer })
      try { c.stdin.write(id + "\t" + command + (fields && fields.length ? "\t" + fields.join("\t") : "") + "\n") }
      catch (err) { clearTimeout(timer); pending.delete(id); reject(workerError("INJECTOR_DOWN")) }
    })
  }

  // Doubao-only: clipboard image paste (worker verifies its own snapshot/restore,
  // caller verifies the new UIA Image node before any Enter).
  function pasteDoubaoImage(imagePath, expectedHwnd) {
    const p64 = Buffer.from(String(imagePath), "utf8").toString("base64")
    return sendSpecial("__paste_doubao_image__", [p64, String(expectedHwnd)], timeoutMs)
  }

  function pasteDoubaoFile(filePath, expectedHwnd) {
    const p64 = Buffer.from(String(filePath), "utf8").toString("base64")
    return sendSpecial("__paste_doubao_file__", [p64, String(expectedHwnd)], timeoutMs)
  }

  // Exact Doubao chat window + editable focus checked again in the worker; sends
  // exactly one Enter. Caller must have already verified the image via UIA.
  function submitDoubaoEnter(expectedHwnd) {
    return sendSpecial("__doubao_enter__", [String(expectedHwnd)], timeoutMs)
  }

  // Generic (any foreground window with editable UIA focus): clipboard image paste,
  // no Enter. Used by generic attachment profiles (e.g. 元宝).
  function pasteImage(imagePath, expectedHwnd, expectedProfile) {
    const p64 = Buffer.from(String(imagePath), "utf8").toString("base64")
    return sendSpecial("__paste_image__", [p64, String(expectedHwnd), String(expectedProfile || "")], timeoutMs)
  }

  // Generic file paste (CF_HDROP clipboard), no Enter.
  function pasteFile(filePath, expectedHwnd, expectedProfile) {
    const p64 = Buffer.from(String(filePath), "utf8").toString("base64")
    return sendSpecial("__paste_file__", [p64, String(expectedHwnd), String(expectedProfile || "")], timeoutMs)
  }

  // Generic single Enter (same focus guards, no app gate).
  function submitEnter(expectedHwnd, expectedProfile) {
    return sendSpecial("__enter__", [String(expectedHwnd), String(expectedProfile || "")], timeoutMs)
  }

  // Live dictation into a generic editable control (WPS/表格/记事本/搜索栏等).
  // The worker locks the focused element; updates replace only the changed suffix;
  // ending the session never sends Enter.
  function syncStart() {
    return sendSpecial("__sync_begin__", [], timeoutMs)
  }

  function syncUpdate(text) {
    const b64 = Buffer.from(String(text ?? ""), "utf8").toString("base64")
    return sendSpecial("__sync_update__", [b64], syncUpdateTimeoutMs(text, timeoutMs))
  }

  function syncEnd() {
    return sendSpecial("__sync_end__", [], 3000)
  }

  return {
    inject,
    foregroundKind,
    pasteDoubaoImage,
    pasteDoubaoFile,
    submitDoubaoEnter,
    pasteImage,
    submitEnter,
    pasteFile,
    syncStart,
    syncUpdate,
    syncEnd,
    warmup,
    dispose: () => {
      disposed = true
      if (child) { try { child.stdin.end() } catch {} ; try { child.kill() } catch {} ; child = null }
      rejectPending("INJECTOR_DOWN")
    },
    get started() { return !!child }
  }
}
