// 常驻 UIA 快照进程的 Node 客户端。
// 与 win_injector 相同的思路：一个隐藏常驻 powershell 进程 + tab 协议，
// 取代之前"每轮轮询新起一个 powershell.exe"的两份一次性读屏脚本。
// 协议：请求 `<id>\t<command>[\t<arg>]`，响应 `<id>\tOK\t<base64 json>` 或 `<id>\tERR\t<msg>`。
import { spawn } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WINDOWS_CACHE_MS = 3000

export function createUiaClient(opts = {}) {
  const platform = opts.platform ?? process.platform
  const scriptPath = opts.scriptPath ?? path.join(HERE, "uia_worker.ps1")
  const timeoutMs = opts.timeoutMs ?? 9000
  const spawnImpl = opts.spawnImpl ?? spawn
  const log = opts.log ?? (() => {})
  let child = null
  let buf = ""
  let nextId = 1
  let disposed = false
  let stderrTail = ""
  let windowsCache = { at: 0, list: null }
  const pending = new Map()

  function rejectAll(message) {
    for (const [id, p] of pending) {
      clearTimeout(p.timer)
      pending.delete(id)
      p.reject(new Error(message))
    }
  }
  function stopChild(message) {
    const c = child
    child = null
    if (c) { try { c.kill() } catch {} }
    rejectAll(message)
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
    if (parts[0] === "OK") {
      try {
        const json = Buffer.from(parts[1] || "", "base64").toString("utf8")
        p.resolve(JSON.parse(json))
      } catch (err) {
        p.reject(new Error("UIA worker 响应解析失败：" + (err && err.message ? err.message : err)))
      }
    } else if (parts[0] === "ERR") {
      p.reject(new Error(parts[1] || "UIA worker 失败"))
    } else {
      p.reject(new Error("UIA worker 协议错误"))
    }
  }
  function ensureChild() {
    if (child && child.exitCode === null && !child.killed) return child
    const ps = opts.powershellPath ?? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    const c = spawnImpl(ps, ["-NoProfile", "-NonInteractive", "-Sta", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", scriptPath], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] })
    child = c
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
    c.stderr.on("data", (chunk) => { stderrTail = (stderrTail + chunk.toString("utf8")).slice(-2000); log("[xiaoyi-voice-bridge] uia worker stderr bytes=" + chunk.length) })
    c.stdin.on("error", () => {})
    c.on("error", () => { if (child === c) stopChild("UIA worker 崩溃") })
    c.on("exit", () => { if (child === c) stopChild("UIA worker 退出") })
    return c
  }
  function request(command, arg, ms) {
    if (platform !== "win32") return Promise.reject(new Error("UIA 仅支持 Windows"))
    return new Promise((resolve, reject) => {
      if (disposed) return reject(new Error("UIA worker 已关闭"))
      let c
      try { c = ensureChild() } catch (err) { return reject(new Error("UIA worker 启动失败")) }
      const id = String(nextId++)
      const timer = setTimeout(() => {
        if (!pending.has(id)) return
        pending.delete(id)
        reject(new Error("UIA worker 超时"))
        if (child === c) stopChild("UIA worker 超时")
      }, ms ?? timeoutMs)
      if (timer.unref) timer.unref()
      pending.set(id, { resolve, reject, timer })
      const line = id + "\t" + command + (arg !== undefined && arg !== null ? "\t" + String(arg) : "") + "\n"
      try { c.stdin.write(line) } catch (err) { clearTimeout(timer); pending.delete(id); reject(new Error("UIA worker 写入失败")) }
    })
  }
  async function windows() {
    const now = Date.now()
    if (windowsCache.list && now - windowsCache.at < WINDOWS_CACHE_MS) return windowsCache.list
    const res = await request("windows", undefined)
    const list = res && Array.isArray(res.windows) ? res.windows : []
    windowsCache = { at: now, list }
    return list
  }
  // hwnd>0：直接读那个窗口；titleContains：按标题找窗口（豆包旧行为）；否则读前台窗口。
  async function snapshot(options = {}) {
    const hwnd = Number(options.hwnd) || 0
    const titleContains = Array.isArray(options.titleContains) ? options.titleContains : []
    if (hwnd > 0) return request("snapshot", String(hwnd))
    if (titleContains.length) {
      const wins = await windows()
      const found = wins.find(w => w && w.hwnd && titleContains.some(t => String(w.title ?? "").toLowerCase().includes(String(t).toLowerCase())))
      if (!found || !found.hwnd) return { ok: false, error: "no_matching_window" }
      return request("snapshot", String(found.hwnd))
    }
    return request("snapshot", "0")
  }
  return {
    windows,
    snapshot,
    focus: () => request("focus", undefined),
    dispose: () => {
      disposed = true
      if (child) { try { child.stdin.end() } catch {}; try { child.kill() } catch {}; child = null }
      rejectAll("UIA worker 已关闭")
    },
    get started() { return !!child },
  }
}
