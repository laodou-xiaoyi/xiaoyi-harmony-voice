import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

export const DEFAULT_SYSTEM_PROMPT =
  "你是手机语音助手。请用简短、自然、口语化的中文直接回答，通常一到三句话，不超过100个字。不要输出 Markdown、列表、代码块或长链接，不要调用任何工具。"

export function defaultCodebuddyEntry(env = process.env) {
  const appData = env.APPDATA || path.join(env.USERPROFILE || "", "AppData", "Roaming")
  return path.join(appData, "npm", "node_modules", "@tencent-ai", "codebuddy-code", "bin", "codebuddy")
}

export function resolveCodebuddyEntry(config = {}, env = process.env) {
  const explicit = String(config.codebuddyEntry || env.XIAOYI_CODEBUDDY_ENTRY || "").trim()
  if (explicit) return explicit
  return defaultCodebuddyEntry(env)
}

export function buildCodebuddyArgs(entry, text, options = {}) {
  const model = String(options.model || "deepseek-v4.1-flash")
  const effort = String(options.effort || "minimal")
  const systemPrompt = String(options.systemPrompt || DEFAULT_SYSTEM_PROMPT)
  return [
    entry,
    "-p",
    "--output-format", "json",
    "--model", model,
    "--tools", "",
    "--no-session-persistence",
    "--max-turns", "1",
    "--effort", effort,
    "--system-prompt", systemPrompt,
    String(text || ""),
  ]
}

function tryParseJson(text) {
  try { return JSON.parse(text) } catch { return null }
}

function parseJsonLoose(text) {
  const raw = String(text || "").trim()
  if (!raw) return null
  const direct = tryParseJson(raw)
  if (direct) return direct
  const arrayStart = raw.indexOf("[")
  const arrayEnd = raw.lastIndexOf("]")
  if (arrayStart >= 0 && arrayEnd > arrayStart) {
    const parsed = tryParseJson(raw.slice(arrayStart, arrayEnd + 1))
    if (parsed) return parsed
  }
  const objectStart = raw.indexOf("{")
  const objectEnd = raw.lastIndexOf("}")
  if (objectStart >= 0 && objectEnd > objectStart) {
    const parsed = tryParseJson(raw.slice(objectStart, objectEnd + 1))
    if (parsed) return parsed
  }
  return null
}

function textFromAssistantMessage(event) {
  if (!event || event.type !== "message" || event.role !== "assistant") return ""
  const content = Array.isArray(event.content) ? event.content : []
  return content
    .map(item => item && item.type === "output_text" && typeof item.text === "string" ? item.text : "")
    .filter(Boolean)
    .join("")
    .trim()
}

export function parseCodebuddyOutput(stdout) {
  const parsed = parseJsonLoose(stdout)
  if (!parsed) throw new Error("CodeBuddy CLI 没有返回可解析的 JSON")
  const events = Array.isArray(parsed) ? parsed : [parsed]
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (!e || typeof e !== "object") continue
    if (e.type === "result") {
      if (e.is_error === true || (e.subtype && e.subtype !== "success")) {
        throw new Error(String(e.result || e.error || "CodeBuddy CLI 返回错误"))
      }
      if (typeof e.result === "string" && e.result.trim()) return e.result.trim()
    }
  }
  for (let i = events.length - 1; i >= 0; i--) {
    const text = textFromAssistantMessage(events[i])
    if (text) return text
  }
  throw new Error("CodeBuddy CLI 回复为空")
}

export function askCodebuddy(text, options = {}) {
  const entry = resolveCodebuddyEntry(options)
  if (!entry || !fs.existsSync(entry)) {
    return Promise.reject(new Error(
      "未找到 CodeBuddy CLI。请先安装 @tencent-ai/codebuddy-code 并完成登录，或在配置中设置 codebuddyEntry。"
    ))
  }
  const model = String(options.model || "deepseek-v4.1-flash")
  const cwd = String(options.cwd || process.cwd())
  const timeoutMs = Math.max(5000, Number(options.timeoutMs) || 420000)
  const args = buildCodebuddyArgs(entry, text, {
    model,
    effort: options.effort,
    systemPrompt: options.systemPrompt,
  })
  const startedAt = Date.now()
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(process.execPath, args, {
        cwd,
        env: { ...process.env, ...(options.env || {}) },
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      })
    } catch (error) {
      reject(new Error("启动 CodeBuddy CLI 失败：" + (error && error.message ? error.message : String(error))))
      return
    }
    let stdout = ""
    let stderr = ""
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn(value)
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      finish(reject, new Error("CodeBuddy CLI 回复超时"))
    }, timeoutMs)
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", chunk => {
      if (stdout.length < 8 * 1024 * 1024) stdout += chunk
    })
    child.stderr.on("data", chunk => {
      if (stderr.length < 64 * 1024) stderr += chunk
    })
    child.on("error", error => {
      finish(reject, new Error("CodeBuddy CLI 启动失败：" + (error && error.message ? error.message : String(error))))
    })
    child.on("close", code => {
      if (code !== 0) {
        const detail = (stderr || stdout).replace(/\s+/g, " ").trim().slice(-240)
        finish(reject, new Error("CodeBuddy CLI 退出码 " + code + (detail ? "：" + detail : "")))
        return
      }
      try {
        const reply = parseCodebuddyOutput(stdout)
        finish(resolve, { reply, model, durationMs: Date.now() - startedAt })
      } catch (error) {
        finish(reject, error)
      }
    })
  })
}
