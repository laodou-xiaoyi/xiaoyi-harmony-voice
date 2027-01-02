// 内部网络控制平面：活动局域网 IPv4 枚举、过滤与网段判断。
import os from "node:os"
const EXCLUDE_IFACE = /(vethernet|wsl|hyper-v|vmware|virtualbox|docker|tailscale|zerotier|loopback|bluetooth|virtual|tap|tun|pcap)/i
export const DISCOVERY_PROTOCOL = "xiaoyi.voice.discovery"
export const SERVICE_ID = "xiaoyi-voice-bridge"
export const EXPECTED_SPKI_PIN = "m9xTsOa846pcq3PsWNhvjjlu2a8Ow5XWWPo+T4IMAEY="
export const REQUEST_FIELDS = ["protocol", "version", "type", "service", "requestId"]

export function isRfc1918(ip) {
  if (typeof ip !== "string") return false
  const p = ip.split(".")
  if (p.length !== 4 || p.some((x) => !/^(0|[1-9]\d{0,2})$/.test(x) || Number(x) > 255)) return false
  const [a, b] = p.map(Number)
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}
export function sortIps(list) {
  return Array.from(new Set((list || []).filter(isRfc1918))).sort((a, b) => {
    const x = a.split(".").map(Number), y = b.split(".").map(Number)
    for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] - y[i]
    return 0
  })
}
export function listActiveAddresses(ifaces = os.networkInterfaces()) {
  const out = []
  for (const [name, entries] of Object.entries(ifaces || {})) {
    if (EXCLUDE_IFACE.test(name)) continue
    for (const e of entries || []) if (e.family === "IPv4" && !e.internal && isRfc1918(e.address)) out.push(e.address)
  }
  return sortIps(out)
}
export function samePrivateSubnet(a, b, prefixLen = 24) {
  if (!isRfc1918(a) || !isRfc1918(b)) return false
  const mask = prefixLen === 24 ? 0xffffff00 : 0xffffffff
  const toInt = (ip) => ip.split(".").reduce((n, p) => ((n << 8) | Number(p)) >>> 0, 0)
  return (toInt(a) & mask) === (toInt(b) & mask)
}
export function isLocalSource(sourceIp, addresses, allowLoopback = false) {
  if (allowLoopback && (sourceIp === "127.0.0.1" || sourceIp === "::1")) return true
  return (addresses || []).some((ip) => samePrivateSubnet(sourceIp, ip, 24))
}
