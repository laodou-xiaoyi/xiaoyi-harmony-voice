#!/usr/bin/env node
import fs from "node:fs"
import path from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"
import { apply, name } from "./index.js"

const HERE = path.dirname(fileURLToPath(import.meta.url))

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--config") out.config = argv[++i]
    else if (arg === "--port") out.port = Number(argv[++i])
    else if (arg === "--host") out.host = argv[++i]
    else if (arg === "--token") out.token = argv[++i]
    else if (arg === "--debug") out.debug = true
    else if (arg === "--help" || arg === "-h") out.help = true
  }
  return out
}

function loadConfig(args) {
  const localDefault = path.join(HERE, "bridge.config.local.json")
  const configPath = args.config ? path.resolve(args.config) : (fs.existsSync(localDefault) ? localDefault : "")
  let config = {}
  if (configPath) {
    config = JSON.parse(fs.readFileSync(configPath, "utf8"))
  }
  const merged = {
    ...config,
    host: args.host ?? config.host ?? "127.0.0.1",
    port: args.port ?? Number(config.port) ?? 17890,
    token: args.token ?? config.token ?? process.env.XIAOYI_VOICE_TOKEN ?? "",
    debug: args.debug === true ? true : config.debug === true,
    standalone: true,
  }
  if (!merged.token) {
    throw new Error("缺少 token：请在 bridge.config.local.json 中设置 token，或设置 XIAOYI_VOICE_TOKEN。")
  }
  if (!merged.codebuddyCwd) merged.codebuddyCwd = path.dirname(HERE)
  merged.codebuddyModel = merged.codebuddyModel || "deepseek-v4.1-flash"
  return { config: merged, configPath }
}

const args = parseArgs(process.argv.slice(2))
if (args.help) {
  console.log("用法: node standalone.mjs [--config path] [--host 127.0.0.1] [--port 17890] [--debug]")
  console.log("token 从配置文件或 XIAOYI_VOICE_TOKEN 读取。")
  process.exit(0)
}

let cleanup = null
let stopping = false
function stop(signal) {
  if (stopping) return
  stopping = true
  console.log("[xiaoyi-voice-bridge] stopping (" + signal + ")")
  Promise.resolve(typeof cleanup === "function" ? cleanup() : null)
    .catch(() => {})
    .finally(() => process.exit(0))
}
process.on("SIGINT", () => stop("SIGINT"))
process.on("SIGTERM", () => stop("SIGTERM"))

try {
  const { config, configPath } = loadConfig(args)
  const ctx = {
    on: () => {},
    effect: (fn) => {
      const disposer = fn()
      if (typeof disposer === "function") cleanup = disposer
      return disposer
    },
    sessionController: {
      prompt: async () => { throw new Error("standalone 模式没有 DSH 会话通道") },
    },
  }
  apply(ctx, config)
  console.log("[xiaoyi-voice-bridge] standalone=" + name + " config=" + (configPath || "CLI/env") + " model=" + config.codebuddyModel)
} catch (error) {
  console.error("[xiaoyi-voice-bridge] standalone startup failed:", error && error.message ? error.message : error)
  process.exit(1)
}
