// 内部网络控制平面：UDP 严格 Schema 发现服务，无状态、只单播、不泄露敏感字段。
import dgram from "node:dgram"
import { DISCOVERY_PROTOCOL, SERVICE_ID, REQUEST_FIELDS, isLocalSource } from "./addresses.mjs"
const REQUEST_MAX = 256, RESPONSE_MAX = 512, REQUEST_ID = /^[A-Za-z0-9_-]{16,64}$/
export const RESPONSE_FIELDS = ["protocol", "version", "type", "service", "requestId", "bridgePort", "addresses"]

export function parseRequest(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0 || buf.length > REQUEST_MAX) return { ok: false, reason: "size" }
  let obj
  try { obj = JSON.parse(buf.toString("utf8")) } catch { return { ok: false, reason: "json" } }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { ok: false, reason: "object" }
  const keys = Object.keys(obj)
  if (keys.length !== REQUEST_FIELDS.length || keys.some((k) => !REQUEST_FIELDS.includes(k))) return { ok: false, reason: "schema" }
  if (obj.protocol !== DISCOVERY_PROTOCOL || obj.version !== 1 || obj.type !== "request" || obj.service !== SERVICE_ID) return { ok: false, reason: "fields" }
  if (typeof obj.requestId !== "string" || !REQUEST_ID.test(obj.requestId)) return { ok: false, reason: "requestId" }
  return { ok: true, requestId: obj.requestId }
}
export function buildResponse(requestId, addresses, bridgePort) {
  const clean = Array.from(new Set(addresses || [])).filter(Boolean).sort().slice(0, 8)
  const buf = Buffer.from(JSON.stringify({ protocol: DISCOVERY_PROTOCOL, version: 1, type: "response", service: SERVICE_ID, requestId, bridgePort, addresses: clean }), "utf8")
  return buf.length <= RESPONSE_MAX && clean.length > 0 ? buf : null
}
export function startDiscovery(options = {}) {
  const { port = 17892, getAddresses = () => [], getSources = null, getBridgePort = () => 17891, allowLoopback = false, logger = () => {}, socketFactory = null } = options
  const stats = { requests: 0, accepted: 0, rejected: 0, reasons: {} }
  const socket = socketFactory ? socketFactory() : dgram.createSocket({ type: "udp4", reuseAddr: true })
  const reject = (reason) => { stats.rejected += 1; stats.reasons[reason] = (stats.reasons[reason] || 0) + 1; logger({ event: "discovery_reject", reason }) }
  socket.on("message", (msg, rinfo) => {
    stats.requests += 1
    const parsed = parseRequest(msg)
    if (!parsed.ok) return reject(parsed.reason)
    const advertised = (getAddresses() || []).slice(0, 8)
    if (!advertised.length) return reject("cert_not_ready")
    if (!isLocalSource(rinfo.address, getSources ? getSources() : advertised, allowLoopback)) return reject("source_not_local")
    const reply = buildResponse(parsed.requestId, advertised, getBridgePort())
    if (!reply) return reject("reply_invalid")
    try { socket.send(reply, rinfo.port, rinfo.address); stats.accepted += 1; logger({ event: "discovery_accept", addressCount: advertised.length }) } catch { reject("send_failed") }
  })
  socket.on("error", (error) => logger({ event: "discovery_error", reason: error.code || "socket_error" }))
  return {
    socket, stats,
    start() {
      return new Promise((resolve) => {
        const onError = (error) => { socket.removeListener("listening", onListen); logger({ event: "discovery_bind_failed", reason: error.code || "bind_error" }); resolve(false) }
        const onListen = () => { socket.removeListener("error", onError); resolve(true) }
        socket.once("error", onError); socket.once("listening", onListen)
        try { socket.bind(port, "0.0.0.0") } catch { resolve(false) }
      })
    },
    close() { return new Promise((resolve) => { try { socket.close(() => resolve()) } catch { resolve() } }) },
  }
}
