// 门 3：鸿蒙/安卓共同自动发现与切换契约的可测核心（两端各自实现，行为一致）。
import { isRfc1918, sortIps } from "../../voice_bridge/network/addresses.mjs"

export const PROTOCOL = "xiaoyi.voice.discovery"
export const SERVICE = "xiaoyi-voice-bridge"
export const DISCOVERY_PORT = 17892
export const BRIDGE_PORT = 17891
export const SPKI_PIN = "m9xTsOa846pcq3PsWNhvjjlu2a8Ow5XWWPo+T4IMAEY="
export const DISCOVERY_TIMEOUT_MS = 2000
export const MAX_CANDIDATES = 8
export const RESPONSE_FIELDS = ["protocol", "version", "type", "service", "requestId", "bridgePort", "addresses"]
const REQUEST_ID = /^[A-Za-z0-9_-]{16,64}$/

export function parseResponse(buf, expectedRequestId) {
  let obj
  try { obj = JSON.parse(Buffer.isBuffer(buf) ? buf.toString("utf8") : String(buf)) } catch { return { ok: false, reason: "json" } }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { ok: false, reason: "object" }
  const keys = Object.keys(obj)
  if (keys.length !== RESPONSE_FIELDS.length || keys.some((k) => !RESPONSE_FIELDS.includes(k))) return { ok: false, reason: "schema" }
  if (obj.protocol !== PROTOCOL || obj.version !== 1 || obj.type !== "response" || obj.service !== SERVICE) return { ok: false, reason: "fields" }
  if (!REQUEST_ID.test(obj.requestId) || obj.requestId !== expectedRequestId) return { ok: false, reason: "requestId" }
  if (!Number.isInteger(obj.bridgePort) || obj.bridgePort < 1 || obj.bridgePort > 65535) return { ok: false, reason: "port" }
  if (!Array.isArray(obj.addresses) || obj.addresses.length > MAX_CANDIDATES) return { ok: false, reason: "addresses" }
  return { ok: true, bridgePort: obj.bridgePort, addresses: sortIps(obj.addresses).slice(0, MAX_CANDIDATES) }
}

export function orderedCandidates(manualIp, savedIp, knownIps = [], discoveredIps = []) {
  const out = []
  for (const ip of [manualIp, savedIp, ...knownIps, ...discoveredIps]) {
    if (isRfc1918(ip) && !out.includes(ip)) out.push(ip)
  }
  return out.slice(0, MAX_CANDIDATES)
}

export function isXiaoyiHealth(payload) {
  return !!payload && payload.ok === true && payload.standalone === true &&
    typeof payload.version === "string" && payload.version.length > 0 &&
    payload.profiles === 7 && !!payload.metrics && typeof payload.metrics === "object"
}

export function createController(deps = {}) {
  const store = deps.store || (() => {
    let data = { manualIp: "", savedIp: "", lastVerifiedIp: "" }
    return { read: () => ({ ...data }), write: (v) => { data = { ...data, ...v } }, clear: () => { data = { manualIp: "", savedIp: "", lastVerifiedIp: "" } } }
  })()
  const discover = deps.discover || (() => [])
  const verify = deps.verify || (() => ({ ok: false, reason: "unverified" }))
  const threshold = deps.consecutiveFailures ?? 2

  return {
    store,
    state: () => store.read(),
    // 当前地址健康时不广播；连续确认不可达后才启动约 2 秒发现。
    onHealthResult(ok, requestId) {
      const s = store.read()
      if (ok) { s.consecutiveFailures = 0; store.write(s); return { discovered: [], switched: false } }
      s.consecutiveFailures = (s.consecutiveFailures || 0) + 1
      store.write(s)
      if (s.consecutiveFailures < threshold) return { discovered: [], switched: false }
      const rid = requestId || "AbCdEfGh12345678_iJkLmN"
      const raw = discover(rid)
      const candidates = []
      for (const packet of raw) {
        const parsed = parseResponse(packet, rid)
        if (parsed.ok && parsed.bridgePort === BRIDGE_PORT) for (const ip of parsed.addresses) if (!candidates.includes(ip)) candidates.push(ip)
      }
      const list = orderedCandidates(s.manualIp, s.savedIp || s.lastVerifiedIp, deps.knownIps || [], candidates.slice(0, MAX_CANDIDATES))
      const verified = []
      for (const ip of list) {
        const v = verify(ip, deps.tls || {})
        if (v && v.ok === true) verified.push(ip)
      }
      if (!verified.length) return { discovered: candidates, switched: false }
      const current = s.manualIp || s.savedIp || s.lastVerifiedIp
      const nextIp = verified[0]
      const changed = nextIp !== current
      const manualOverride = s.manualIp && changed ? nextIp : ""
      if (changed) store.write({ manualIp: s.manualIp ? nextIp : "", savedIp: nextIp, lastVerifiedIp: nextIp, consecutiveFailures: 0 })
      else store.write({ consecutiveFailures: 0 })
      return { discovered: candidates, verified, switched: changed, nextIp, manualOverride, inFlightRequestIdUntouched: true }
    },
    setManual(ip) {
      if (!isRfc1918(ip)) return false
      store.write({ manualIp: ip, savedIp: ip, lastVerifiedIp: ip, consecutiveFailures: 0 })
      return true
    },
    clearManual() { store.write({ manualIp: "" }) },
    // 在途请求只记录原 requestId，地址切换不改变它，不重发。
    sendRequest(requestId) {
      const s = store.read()
      return { requestId, address: s.manualIp || s.savedIp || s.lastVerifiedIp, resent: false }
    },
  }
}
