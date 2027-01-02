// WorkBuddy desktop is Electron with no accessible UIA tree. The visible UI
// receives text through SendInput; its local session JSONL is the reliable
// read-only source for the matching assistant reply.
import fs from "node:fs"
import path from "node:path"
import os from "node:os"

export function resolveWorkbuddyProjectsRoot(cfg = {}, env = process.env, home = os.homedir()) {
  const explicit = String(cfg.workbuddyProjectsDir || env.XIAOYI_WORKBUDDY_PROJECTS || "").trim()
  return explicit || path.join(home, ".workbuddy-ai", "projects")
}

function normalizeText(value) {
  return String(value ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim()
}

function inputParts(content) {
  if (typeof content === "string") return [content]
  if (!Array.isArray(content)) return []
  const parts = []
  for (const part of content) {
    if (part && typeof part === "object" && (part.type === "input_text" || part.type === "text") && typeof part.text === "string") {
      parts.push(part.text)
    }
  }
  return parts
}

export function extractWorkbuddyUserQuery(content) {
  const parts = inputParts(content)
  for (let i = parts.length - 1; i >= 0; i--) {
    const match = parts[i].match(/<user_query>([\s\S]*?)<\/user_query>/i)
    if (match) return normalizeText(match[1])
  }
  return parts.length ? normalizeText(parts[parts.length - 1]) : ""
}

export function extractWorkbuddyAssistantText(content) {
  if (typeof content === "string") return normalizeText(content)
  if (!Array.isArray(content)) return ""
  const parts = []
  for (const part of content) {
    if (part && typeof part === "object" && (part.type === "output_text" || part.type === "text") && typeof part.text === "string" && part.text.trim()) {
      parts.push(part.text)
    }
  }
  return normalizeText(parts.join("\n"))
}

function hasSummaryBlock(content) {
  if (typeof content === "string") return /<cb_summary>/i.test(content)
  return Array.isArray(content) && content.some((part) => part && typeof part.text === "string" && /<cb_summary>/i.test(part.text))
}

export function hasWorkbuddyAttachment(content) {
  // WorkBuddy 偶尔会写入 <cb_summary> 上下文摘要；它不是用户新消息，
  // 里面的历史 @image# / 文件路径不能当成这一轮的附件。
  if (hasSummaryBlock(content)) return false
  if (!Array.isArray(content)) return false
  if (content.some((part) => part && typeof part === "object" && /blob_ref/i.test(String(part.type || "")))) return true
  const parts = inputParts(content)
  for (let i = parts.length - 1; i >= 0; i--) {
    const match = parts[i].match(/<user_query>([\s\S]*?)<\/user_query>/i)
    if (match) return /@"[^"]+"/.test(match[1]) || /@(?:image|file)#\d+/i.test(match[1])
  }
  return parts.some((text) => !/<(?:system-reminder|cb_summary)\b/i.test(text) && (/@"[^"]+"/.test(text) || /@(?:image|file)#\d+/i.test(text)))
}

export function listWorkbuddySessionFiles(root) {
  let dirs = []
  try { dirs = fs.readdirSync(root, { withFileTypes: true }) } catch { return [] }
  const files = []
  for (const dirEntry of dirs) {
    if (!dirEntry.isDirectory()) continue
    const projectDir = path.join(root, dirEntry.name)
    let entries = []
    try { entries = fs.readdirSync(projectDir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue
      const fullPath = path.join(projectDir, entry.name)
      try {
        const stat = fs.statSync(fullPath)
        files.push({ path: fullPath, size: stat.size, mtimeMs: stat.mtimeMs })
      } catch {}
    }
  }
  return files
}

export function snapshotWorkbuddySessions(root) {
  const snapshot = {}
  for (const file of listWorkbuddySessionFiles(root)) snapshot[file.path] = file.size
  return snapshot
}

export function createWorkbuddyTurnState() {
  return {
    matched: false,
    matchedTimestamp: 0,
    conversationRequestId: "",
    assistantTexts: [],
    lastAssistant: "",
    terminal: false,
    stopReason: null,
    done: false,
    error: "",
  }
}

export function processWorkbuddyLine(state, rawLine, expectedText, options = {}) {
  const line = String(rawLine ?? "").trim()
  if (!line) return state
  let obj
  try { obj = JSON.parse(line) } catch { return state }

  if (!state.matched) {
    if (obj.type !== "message" || obj.role !== "user") return state
    if (hasSummaryBlock(obj.content)) return state
    const minTimestamp = Number(options && options.minTimestamp) || 0
    if (minTimestamp > 0 && typeof obj.timestamp === "number" && obj.timestamp < minTimestamp) return state
    const expected = normalizeText(expectedText)
    const allowAnyUser = options && options.matchAnyUser === true
    const requireAttachment = options && options.requireAttachment === true
    if (requireAttachment && !hasWorkbuddyAttachment(obj.content)) return state
    if (!allowAnyUser) {
      if (!expected) return state
      const query = extractWorkbuddyUserQuery(obj.content)
      const allInput = normalizeText(inputParts(obj.content).join("\n"))
      if (query !== expected && !allInput.includes(expected)) return state
    }
    state.matched = true
    state.matchedTimestamp = typeof obj.timestamp === "number" ? obj.timestamp : Date.now()
    state.conversationRequestId = String(
      (obj.providerData && obj.providerData.conversationRequestId) ||
      (obj.providerData && obj.providerData.conversation_request_id) ||
      obj.conversationRequestId || ""
    )
    state.assistantTexts = []
    state.lastAssistant = ""
    return state
  }

  const provider = obj.providerData && typeof obj.providerData === "object" ? obj.providerData : {}
  const requestId = String(provider.conversationRequestId || provider.conversation_request_id || "")
  const sameTurn = !state.conversationRequestId || requestId === state.conversationRequestId
  if (obj.type === "message" && obj.role === "assistant" && sameTurn) {
    const text = extractWorkbuddyAssistantText(obj.content)
    if (text) {
      if (obj.status !== "streaming" && obj.status !== "in_progress") state.assistantTexts.push(text)
      state.lastAssistant = text
    }
    return state
  }
  if (obj.type === "acp-terminal-state") {
    const rid = String(obj.requestId || obj.rootRequestId || "")
    if (state.conversationRequestId && rid && rid !== state.conversationRequestId) return state
    state.terminal = true
    state.stopReason = obj.stopReason ? String(obj.stopReason) : null
    if (state.lastAssistant) state.done = true
    else state.error = "WorkBuddy 这一轮没有文字回复。"
  }
  return state
}

function readAppendedText(filePath, offset, size) {
  if (size <= offset) return { text: "", nextOffset: offset }
  const length = size - offset
  const buffer = Buffer.alloc(length)
  const fd = fs.openSync(filePath, "r")
  try {
    const read = fs.readSync(fd, buffer, 0, length, offset)
    return { text: buffer.subarray(0, read).toString("utf8"), nextOffset: offset + read }
  } finally {
    try { fs.closeSync(fd) } catch {}
  }
}

export async function watchWorkbuddyReply({
  root,
  baseline = {},
  text,
  job = null,
  closed = () => false,
  timeoutMs = 420000,
  pollMs = 300,
  onPartial = () => {},
  matchAnyUser = false,
  requireAttachment = false,
  settleMs = 600,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (!root) return { ok: false, error: "WorkBuddy 会话目录未配置。" }
  const startedAt = Date.now()
  const minTimestamp = startedAt - 5000
  const settleUntil = matchAnyUser ? startedAt + Math.max(0, Number(settleMs) || 0) : 0
  const states = new Map()
  for (const [filePath, size] of Object.entries(baseline || {})) {
    states.set(filePath, { offset: Number(size) || 0, buffer: "", turn: createWorkbuddyTurnState() })
  }
  const limitMs = Number.isFinite(timeoutMs) ? timeoutMs : 420000
  let deadline = Date.now() + limitMs
  const candidates = new Map()
  let lastAssistantSeen = "", streamedText = ""

  while (!closed() && (!job || job.state === "pending")) {
    const files = listWorkbuddySessionFiles(root)
    for (const file of files) {
      let state = states.get(file.path)
      if (!state) {
        if (Object.prototype.hasOwnProperty.call(baseline || {}, file.path)) {
          state = { offset: Number(baseline[file.path]) || 0, buffer: "", turn: createWorkbuddyTurnState() }
        } else {
          state = { offset: 0, buffer: "", turn: createWorkbuddyTurnState() }
        }
        states.set(file.path, state)
      }
      if (file.size < state.offset) {
        state.offset = 0
        state.buffer = ""
        state.turn = createWorkbuddyTurnState()
        candidates.delete(file.path)
      }
      if (file.size > state.offset) {
        try {
          const chunk = readAppendedText(file.path, state.offset, file.size)
          state.offset = chunk.nextOffset
          state.buffer += chunk.text
        } catch {
          continue
        }
        let newline = state.buffer.indexOf("\n")
        while (newline >= 0) {
          const line = state.buffer.slice(0, newline)
          state.buffer = state.buffer.slice(newline + 1)
          processWorkbuddyLine(state.turn, line, text, { matchAnyUser, requireAttachment, minTimestamp })
          newline = state.buffer.indexOf("\n")
        }
      }
      if (state.turn.matched) {
        let candidate = candidates.get(file.path)
        if (!candidate) {
          candidate = { filePath: file.path, matchTs: state.turn.matchedTimestamp || Date.now(), state: state.turn, doneAt: 0 }
          candidates.set(file.path, candidate)
        } else {
          candidate.state = state.turn
        }
        if (state.turn.done && !candidate.doneAt) candidate.doneAt = Date.now()
      }
    }
    if (candidates.size > 0) {
      const list = [...candidates.values()]
      // 多个 WorkBuddy 会话同时出现新消息时，选本轮用户消息时间最接近本次监听的候选，
      // 避免按目录顺序误锁到后台其他会话。
      const best = list.slice().sort((a, b) => {
        const da = Math.abs(a.matchTs - startedAt)
        const db = Math.abs(b.matchTs - startedAt)
        if (da !== db) return da - db
        if (a.matchTs !== b.matchTs) return b.matchTs - a.matchTs
        return a.filePath.localeCompare(b.filePath)
      })[0]
      const ready = Date.now() >= settleUntil || (list.length === 1 && !matchAnyUser)
      if (ready && best.state.error) return { ok: false, error: best.state.error }
      if (ready && best.state.done) {
        return { ok: true, text: best.state.lastAssistant, reason: best.state.stopReason || "end_turn", sessionFile: best.filePath }
      }
      if (best.state.lastAssistant && job && best.state.lastAssistant !== lastAssistantSeen) {
        if (streamedText && lastAssistantSeen && best.state.lastAssistant.startsWith(lastAssistantSeen)) streamedText = streamedText.slice(0, streamedText.length - lastAssistantSeen.length)
        lastAssistantSeen = best.state.lastAssistant; streamedText = (streamedText ? streamedText + "\n" : "") + lastAssistantSeen
        job.partial = streamedText; job.progressAt = Date.now(); deadline = Date.now() + limitMs
        try { onPartial(streamedText) } catch {}
      }
    }
    if (Date.now() >= deadline) break
    await sleep(pollMs)
  }
  if (closed()) return { ok: false, closed: true, error: "语音桥已关闭。" }
  const limitMinutes = Math.max(1, Math.round(limitMs / 60000))
  return { ok: false, timeout: true, error: "等WorkBuddy回复超时（" + limitMinutes + "分钟），请到电脑查看。" }
}
