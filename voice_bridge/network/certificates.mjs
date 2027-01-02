// 内部网络控制平面：固定根证书签发叶证书、校验、平滑轮换与上一张回退。
import fs from "node:fs"
import path from "node:path"
import crypto from "node:crypto"
import tls from "node:tls"
import { execFileSync } from "node:child_process"
import { EXPECTED_SPKI_PIN, isRfc1918, sortIps } from "./addresses.mjs"
const LEAF_SUBJECT = "/CN=xiaoyi-voice-bridge/OU=Xiaoyi Bridge Server"
const ipOrder = (a, b) => { const x = a.split(".").map(Number), y = b.split(".").map(Number); for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0 }
const sanIpsOf = (san) => Array.from(new Set(Array.from(san.matchAll(/IP Address:([0-9.]+)/g), (m) => m[1]))).sort(ipOrder)
const MAX_DAYS = 365, RENEW_WINDOW_MS = 7 * 86400000

export function spkiSha256(key) {
  const der = typeof key === "string" || Buffer.isBuffer(key) ? crypto.createPublicKey(key).export({ type: "spki", format: "der" }) : key.export({ type: "spki", format: "der" })
  return crypto.createHash("sha256").update(der).digest("base64")
}
export function findOpenssl(config = {}, env = process.env, exists = fs.existsSync) {
  for (const bin of [config.opensslPath, env.XIAOYI_OPENSSL, "openssl", "C:/Program Files/Git/usr/bin/openssl.exe"].filter(Boolean)) {
    if (bin === "openssl") { try { execFileSync(bin, ["version"], { encoding: "utf8", timeout: 3000, stdio: "ignore" }); return bin } catch { continue } }
    if (exists(bin)) return bin
  }
  return ""
}
export function certInfo(pem) {
  const c = new crypto.X509Certificate(pem), san = c.subjectAltName || ""
  return {
    cert: c, subject: c.subject, issuer: c.issuer, serial: c.serialNumber, notBefore: c.validFrom, notAfter: c.validTo, ca: c.ca,
    ipAddresses: sanIpsOf(san),
    sanDns: Array.from(san.matchAll(/DNS:([^,\s]+)/g), (m) => m[1]), spkiSha256: spkiSha256(c.publicKey),
  }
}
export function validateLeaf(chainPem, rootPem, keyPem, requiredIps = [], pin = EXPECTED_SPKI_PIN) {
  let root, leaf, info
  try { root = new crypto.X509Certificate(rootPem); leaf = new crypto.X509Certificate(chainPem); info = certInfo(chainPem) } catch { return { ok: false, reason: "malformed PEM", info: null } }
  const fail = (reason) => ({ ok: false, reason, info })
  const now = Date.now(), required = Array.from(new Set(["127.0.0.1", ...sortIps(requiredIps)])).sort(ipOrder)
  if (info.spkiSha256 !== pin) return fail("spki mismatch")
  if (info.issuer !== root.subject || !leaf.verify(root.publicKey)) return fail("chain/signature invalid")
  if (info.ca || !/CN=xiaoyi-voice-bridge\b/.test(info.subject) || !/OU=Xiaoyi Bridge Server\b/.test(info.subject)) return fail("leaf CA or subject invalid")
  if (info.issuer !== root.subject) return fail("issuer mismatch")
  if (now < Date.parse(info.notBefore) || now > Date.parse(info.notAfter)) return fail("certificate expired or not yet valid")
  if (Date.parse(info.notAfter) > Date.parse(root.validTo) || Date.parse(info.notAfter) - now > (MAX_DAYS + 1) * 86400000) return fail("validity exceeds limit")
  if (required.some((ip) => !info.ipAddresses.includes(ip)) || !info.sanDns.includes("localhost")) return fail("missing SAN")
  if (info.ipAddresses.some((ip) => ip !== "127.0.0.1" && !isRfc1918(ip))) return fail("unexpected SAN")
  try { tls.createSecureContext({ cert: chainPem, key: keyPem }) } catch (e) { return fail("secure context failed: " + e.message) }
  return { ok: true, info }
}
export function shouldRenew(meta, addresses = [], historyIps = [], now = Date.now()) {
  if (!meta || !meta.notAfter || !Array.isArray(meta.ipAddresses)) return true
  if (Array.from(new Set(["127.0.0.1", ...sortIps([...addresses, ...historyIps])])).some((ip) => !meta.ipAddresses.includes(ip))) return true
  return Date.parse(meta.notAfter) - now <= RENEW_WINDOW_MS
}
export function writeAtomic(file, data) {
  const tmp = file + ".tmp"
  fs.writeFileSync(tmp, data)
  fs.renameSync(tmp, file)
}
export function issueLeaf(options) {
  const { openssl, rootCertPath, keyPath, tlsDir, addresses = [], historyIps = [], pin = EXPECTED_SPKI_PIN, now = Date.now() } = options
  if (!openssl) return { ok: false, reason: "openssl unavailable" }
  const rootPem = fs.readFileSync(rootCertPath, "utf8"), keyPem = fs.readFileSync(keyPath, "utf8"), rootInfo = certInfo(rootPem)
  if (!rootInfo.ca || rootInfo.spkiSha256 !== pin) return { ok: false, reason: "root pin or CA flag invalid" }
  const days = Math.min(MAX_DAYS, Math.floor((Date.parse(rootInfo.notAfter) - now) / 86400000) - 1)
  if (days < 1) return { ok: false, reason: "root validity too short" }
  const sanIps = Array.from(new Set(["127.0.0.1", ...sortIps([...addresses, ...rootInfo.ipAddresses, ...historyIps])])).sort(ipOrder)
  const tmp = path.join(tlsDir, "tmp-issue-" + crypto.randomBytes(6).toString("hex"))
  const csr = path.join(tmp, "leaf.csr"), ext = path.join(tmp, "leaf.ext"), leaf = path.join(tmp, "leaf.pem")
  const serial = crypto.randomBytes(16); serial[0] &= 0x7f
  const serialHex = serial.toString("hex").toUpperCase()
  try {
    fs.mkdirSync(tmp, { recursive: true })
    fs.writeFileSync(ext, ["basicConstraints=critical,CA:FALSE", "keyUsage=critical,digitalSignature,keyEncipherment", "extendedKeyUsage=serverAuth", "subjectKeyIdentifier=hash", "authorityKeyIdentifier=keyid:always,issuer", "subjectAltName=" + ["DNS:localhost", ...sanIps.map((ip) => "IP:" + ip)].join(","), ""].join("\n"))
    execFileSync(openssl, ["req", "-new", "-key", keyPath, "-subj", LEAF_SUBJECT, "-out", csr], { encoding: "utf8", timeout: 10000, windowsHide: true, stdio: "ignore" })
    execFileSync(openssl, ["x509", "-req", "-in", csr, "-CA", rootCertPath, "-CAkey", keyPath, "-set_serial", "0x" + serialHex, "-days", String(days), "-sha256", "-extfile", ext, "-out", leaf], { encoding: "utf8", timeout: 10000, windowsHide: true, stdio: "ignore" })
    const chain = fs.readFileSync(leaf, "utf8").trimEnd() + "\n" + rootPem.trimEnd() + "\n"
    const check = validateLeaf(chain, rootPem, keyPem, [...addresses, ...historyIps], pin)
    return check.ok ? { ok: true, chain, info: check.info, serial: serialHex, days } : { ok: false, reason: check.reason }
  } catch (e) {
    return { ok: false, reason: "openssl issue failed: " + (e.code || "error") }
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  }
}
export function loadActiveLeaf(tlsDir, rootCertPath, keyPath, requiredIps = [], pin = EXPECTED_SPKI_PIN) {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(tlsDir, "active-leaf.json"), "utf8"))
    const chain = fs.readFileSync(path.join(tlsDir, "bridge-leaf-chain.pem"), "utf8")
    const check = validateLeaf(chain, fs.readFileSync(rootCertPath, "utf8"), fs.readFileSync(keyPath, "utf8"), [...requiredIps, ...(meta.ipAddresses || [])], pin)
    return check.ok ? { ok: true, chain, key: fs.readFileSync(keyPath, "utf8"), meta, info: check.info } : { ok: false, reason: check.reason, meta }
  } catch (e) { return { ok: false, reason: "active leaf unavailable: " + e.code, meta: null } }
}
export function activateLeaf(tlsDir, rootCertPath, keyPath, issued, previousMeta, pin = EXPECTED_SPKI_PIN) {
  const chainPath = path.join(tlsDir, "bridge-leaf-chain.pem"), prevPath = path.join(tlsDir, "bridge-leaf.previous.pem"), metaPath = path.join(tlsDir, "active-leaf.json")
  const rootPem = fs.readFileSync(rootCertPath, "utf8"), keyPem = fs.readFileSync(keyPath, "utf8")
  if (!issued || !issued.info) return { ok: false, reason: "invalid issued object" }
  const validation = validateLeaf(issued.chain, rootPem, keyPem, issued.info.ipAddresses, pin)
  if (!validation.ok) return { ok: false, reason: validation.reason }
  if (previousMeta && previousMeta.chainPath) { try { fs.copyFileSync(path.join(tlsDir, path.basename(previousMeta.chainPath)), prevPath) } catch {} }
  writeAtomic(chainPath, issued.chain)
  const meta = { serial: issued.serial, notBefore: issued.info.notBefore, notAfter: issued.info.notAfter, ipAddresses: issued.info.ipAddresses, spkiSha256: issued.info.spkiSha256, chainPath: "bridge-leaf-chain.pem" }
  writeAtomic(metaPath, JSON.stringify(meta, null, 2) + "\n")
  return { ok: true, chain: issued.chain, key: keyPem, meta, info: validation.info }
}
export function rollbackLeaf(tlsDir, rootCertPath, keyPath, pin = EXPECTED_SPKI_PIN) {
  const prevPath = path.join(tlsDir, "bridge-leaf.previous.pem")
  if (fs.existsSync(prevPath)) {
    const prev = fs.readFileSync(prevPath, "utf8"), validation = validateLeaf(prev, fs.readFileSync(rootCertPath, "utf8"), fs.readFileSync(keyPath, "utf8"), [], pin)
    if (validation.ok) {
      writeAtomic(path.join(tlsDir, "bridge-leaf-chain.pem"), prev)
      const meta = { serial: validation.info.serial, notBefore: validation.info.notBefore, notAfter: validation.info.notAfter, ipAddresses: validation.info.ipAddresses, spkiSha256: validation.info.spkiSha256 }
      writeAtomic(path.join(tlsDir, "active-leaf.json"), JSON.stringify(meta, null, 2) + "\n")
      return { ok: true, chain: prev, meta }
    }
  }
  return { ok: false, fallback: true, chain: fs.readFileSync(rootCertPath, "utf8") }
}
export function applySecureContext(server, chain, key) {
  try { server.setSecureContext({ cert: chain, key }); return true } catch { return false }
}
