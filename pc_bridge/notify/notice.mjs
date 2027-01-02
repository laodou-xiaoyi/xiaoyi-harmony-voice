// 门 2：地址变化提示判定与独立 UI 进程拉起；只传递白名单地址字段。
import fs from "node:fs"
import path from "node:path"
import { spawn, execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, "../..")
const UI_SCRIPT = path.join(HERE, "address_notice.ps1")
export const NOTIFIED_FILE = path.join(REPO, "voice_bridge", "runtime", "notified-state.json")
const STEPS = "优先重新打开语音助手等待自动发现；若自动发现失败，进入“桥设置”，填写新地址，保存后再连接。"

function loadNotified(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")).key || "" } catch { return "" }
}
function saveNotified(key, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + ".tmp"
  fs.writeFileSync(tmp, JSON.stringify({ key, at: new Date().toISOString() }) + "\n", "utf8")
  fs.renameSync(tmp, file)
}

export function buildNoticePayload(state, notifiedKey = "") {
  const current = Array.from(new Set(state.currentAddresses || [])).sort()
  const last = Array.from(new Set(state.lastSuccessfulAddresses || [])).sort()
  if (!current.length) return null
  const firstRun = last.length === 0
  if (!firstRun && current.join(",") === last.join(",")) return null
  const key = JSON.stringify({ old: last, current })
  if (key === notifiedKey) return null
  return {
    firstRun,
    title: firstRun ? "小逸语音桥首次连接说明" : "小逸语音桥地址已变化",
    oldAddresses: last,
    newAddresses: current,
    key,
    steps: STEPS,
  }
}

export function evaluateNotice(state, options = {}) {
  const file = options.notifiedFile || NOTIFIED_FILE
  const payload = buildNoticePayload(state, loadNotified(file))
  if (!payload) return { shown: false }
  const safePayload = { firstRun: payload.firstRun, title: payload.title, oldAddresses: payload.oldAddresses, newAddresses: payload.newAddresses }
  if (options.launcher) options.launcher(safePayload)
  else {
    const payloadFile = path.join(path.dirname(file), "notice-payload.json")
    fs.mkdirSync(path.dirname(payloadFile), { recursive: true })
    fs.writeFileSync(payloadFile, JSON.stringify(safePayload, null, 2) + "\n", "utf8")
    const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", UI_SCRIPT, "-PayloadFile", payloadFile], { detached: true, stdio: "ignore", windowsHide: true })
    child.unref()
  }
  saveNotified(payload.key, file)
  return { shown: true, payload: safePayload }
}

export function stopNoticeProcesses() {
  try {
    execFileSync("powershell.exe", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.CommandLine -like '*address_notice.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"], { encoding: "utf8", timeout: 5000, windowsHide: true })
    return true
  } catch { return false }
}
