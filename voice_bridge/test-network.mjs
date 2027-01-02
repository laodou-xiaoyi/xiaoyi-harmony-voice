import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import crypto from "node:crypto"
import https from "node:https"
import dgram from "node:dgram"
import { EventEmitter } from "node:events"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import {
  DISCOVERY_PROTOCOL, SERVICE_ID, EXPECTED_SPKI_PIN, REQUEST_FIELDS,
  isRfc1918, sortIps, listActiveAddresses, listActiveInterfaces, samePrivateSubnet, isLocalSource,
} from "./network/addresses.mjs"
import {
  findOpenssl, certInfo, spkiSha256, validateLeaf, shouldRenew, issueLeaf,
  loadActiveLeaf, activateLeaf, rollbackLeaf, applySecureContext, writeAtomic,
} from "./network/certificates.mjs"
import { parseRequest, buildResponse, startDiscovery, RESPONSE_FIELDS } from "./network/discovery.mjs"
import { startBridgeNetwork } from "./network/index.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, "..")
const REAL_ROOT = path.join(HERE, "tls", "bridge-cert.pem")
const REAL_KEY = path.join(HERE, "tls", "bridge-key.pem")
const BIN = findOpenssl()

function tmp(prefix = "xiaoyi-net-") { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)) }
function sha(path_) { return crypto.createHash("sha256").update(fs.readFileSync(path_)).digest("hex") }
function makeFixtureRoot(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const key = path.join(dir, "root-key.pem"), crt = path.join(dir, "root-cert.pem")
  execFileSync(BIN, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-days", "3650", "-sha256", "-subj", "/CN=xiaoyi-voice-bridge", "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign", "-addext", "subjectAltName=IP:192.168.1.45,IP:127.0.0.1,DNS:localhost"], { stdio: "ignore" })
  return { key, crt, pin: spkiSha256(fs.readFileSync(crt, "utf8")) }
}
function validRequest(rid = "AbCdEfGh12345678_iJkLmN") {
  return Buffer.from(JSON.stringify({ protocol: DISCOVERY_PROTOCOL, version: 1, type: "request", service: SERVICE_ID, requestId: rid }), "utf8")
}
class FakeSocket extends EventEmitter {
  constructor() { super(); this.sent = []; this.bound = false; this.closed = false }
  bind(port, host) { this.bound = true; this.emit("listening") }
  send(buf, port, address) { this.sent.push({ buf, port, address }) }
  close(cb) { this.closed = true; if (cb) cb() }
  unref() {}
}

test("1-5 IP filtering, single/multi NIC, one change event, no redundant writes, history/atomic state", async () => {
  const ifaces = {
    "以太网 2": [{ family: "IPv4", address: "192.168.1.82", internal: false }],
    "Wi-Fi": [{ family: "IPv4", address: "192.168.31.64", internal: false }],
    "vEthernet (WSL (Hyper-V firewall))": [{ family: "IPv4", address: "172.29.96.1", internal: false }],
    "VMware Network Adapter": [{ family: "IPv4", address: "192.168.222.1", internal: false }],
    "蓝牙网络连接": [{ family: "IPv4", address: "169.254.3.4", internal: false }],
    "Loopback Pseudo-Interface": [{ family: "IPv4", address: "127.0.0.1", internal: true }],
    "Ethernet": [{ family: "IPv4", address: "8.8.8.8", internal: false }],
  }
  assert.deepEqual(listActiveAddresses(ifaces), ["192.168.1.82", "192.168.31.64"])
  assert.deepEqual(listActiveAddresses({ "以太网": [{ family: "IPv4", address: "192.168.1.45", internal: false }] }), ["192.168.1.45"])
  assert.equal(isRfc1918("172.29.96.1"), true)
  assert.equal(isRfc1918("169.254.3.4"), false)
  assert.equal(samePrivateSubnet("192.168.1.23", "192.168.1.82"), true)
  assert.equal(isLocalSource("8.8.8.8", ["192.168.1.82"]), false)
  assert.equal(isLocalSource("127.0.0.1", ["192.168.1.82"], true), true)
  assert.deepEqual(sortIps(["192.168.1.82", "192.168.1.45", "192.168.1.82"]), ["192.168.1.45", "192.168.1.82"])

  const dir = tmp()
  let ip = "192.168.1.45"
  const state = { schema: 1, updatedAt: "", currentAddresses: [], lastSuccessfulAddresses: [], certificate: null }
  const cfg = { port: 17891, discoveryPort: 0, openssl: "" }
  const rt = await startBridgeNetwork(cfg, { state, openssl: "", enumerate: () => [ip], now: () => 1767000000000 })
  assert.equal(rt.getState().currentAddresses.join(","), "192.168.1.45")
  assert.equal(rt.refresh().changed, false, "地址不变不产生新变化")
  ip = "192.168.1.82"
  assert.equal(rt.refresh().changed, true)
  assert.equal(rt.refresh().changed, false, "只产生一次变化")
  const activeLeaf = loadActiveLeaf(path.join(HERE, "tls"), REAL_ROOT, REAL_KEY, ["192.168.1.82"])
  const covered = activeLeaf.ok ? activeLeaf.info.ipAddresses : certInfo(fs.readFileSync(REAL_ROOT, "utf8")).ipAddresses
  assert.deepEqual(rt.getAdvertisedAddresses(), ["192.168.1.82"].filter((ip) => covered.includes(ip)), "只公布当前证书 SAN 覆盖的地址")
  rt.dispose()
  const atomicPath = path.join(dir, "atomic.json")
  writeAtomic(atomicPath, "first")
  assert.throws(() => writeAtomic(dir, "bad"), /EISDIR|EPERM|EEXIST/)
  assert.equal(fs.readFileSync(atomicPath, "utf8"), "first", "写入失败保留上一份有效状态")
})

test("6-12 compatible leaf certificate: CN+OU, SAN, SPKI pin, validity, random serial, negative cases", () => {
  const dir = tmp(), fixture = makeFixtureRoot(dir)
  const issued = issueLeaf({ openssl: BIN, rootCertPath: fixture.crt, keyPath: fixture.key, tlsDir: dir, addresses: ["192.168.1.82"], historyIps: ["192.168.31.64"], pin: fixture.pin })
  assert.equal(issued.ok, true, issued.reason)
  const rootPem = fs.readFileSync(fixture.crt, "utf8"), keyPem = fs.readFileSync(fixture.key, "utf8")
  const check = validateLeaf(issued.chain, rootPem, keyPem, ["192.168.1.82", "192.168.31.64"], fixture.pin)
  assert.equal(check.ok, true, check.reason)
  assert.equal(check.info.ca, false)
  assert.ok(/CN=xiaoyi-voice-bridge\b/.test(check.info.subject) && /OU=Xiaoyi Bridge Server\b/.test(check.info.subject))
  assert.notEqual(check.info.subject, check.info.issuer)
  assert.ok(check.info.ipAddresses.includes("192.168.1.45") && check.info.ipAddresses.includes("192.168.1.82"))
  assert.ok(check.info.ipAddresses.includes("127.0.0.1") && check.info.sanDns.includes("localhost"))
  assert.equal(check.info.spkiSha256, fixture.pin)
  assert.ok(Date.parse(check.info.notAfter) - Date.now() <= 366 * 86400000)
  assert.ok(Date.parse(check.info.notAfter) <= Date.parse(certInfo(rootPem).notAfter))
  assert.ok(/^[0-9A-F]{1,32}$/.test(issued.serial))
  const again = issueLeaf({ openssl: BIN, rootCertPath: fixture.crt, keyPath: fixture.key, tlsDir: dir, addresses: ["192.168.1.82"], pin: fixture.pin })
  assert.notEqual(again.serial, issued.serial)
  assert.equal(validateLeaf(issued.chain, rootPem, keyPem, ["192.168.1.99"], fixture.pin).ok, false, "未写 SAN 的 IP 必须拒绝")
  assert.equal(validateLeaf(issued.chain, fs.readFileSync(makeFixtureRoot(path.join(dir, "other")).crt, "utf8"), keyPem, [], fixture.pin).ok, false, "错误 CA 拒绝")
  assert.equal(validateLeaf(issued.chain, rootPem, keyPem, [], "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=").ok, false, "错误 SPKI 拒绝")
  assert.equal(validateLeaf(rootPem, rootPem, keyPem, ["192.168.1.82"]).ok, false, "不完整/缺 SAN 拒绝")

  const rootHashBefore = sha(REAL_ROOT), keyHashBefore = sha(REAL_KEY)
  const real = issueLeaf({ openssl: BIN, rootCertPath: REAL_ROOT, keyPath: REAL_KEY, tlsDir: tmp(), addresses: ["192.168.1.82"], historyIps: ["192.168.1.45"] })
  assert.equal(real.ok, true, real.reason)
  assert.equal(real.info.spkiSha256, EXPECTED_SPKI_PIN)
  assert.ok(real.info.ipAddresses.includes("192.168.1.82") && real.info.ipAddresses.includes("192.168.1.45"))
  assert.equal(validateLeaf(real.chain, fs.readFileSync(REAL_ROOT, "utf8"), fs.readFileSync(REAL_KEY, "utf8"), ["192.168.1.82"], EXPECTED_SPKI_PIN).ok, true)
  assert.equal(validateLeaf(real.chain, fs.readFileSync(REAL_ROOT, "utf8"), fs.readFileSync(REAL_KEY, "utf8"), ["192.168.1.99"], EXPECTED_SPKI_PIN).ok, false)
  assert.equal(sha(REAL_ROOT), rootHashBefore, "根证书哈希未变")
  assert.equal(sha(REAL_KEY), keyHashBefore, "私钥哈希未变")
  assert.equal(shouldRenew({ notAfter: new Date(Date.now() + 30 * 86400000).toISOString(), ipAddresses: ["127.0.0.1", "192.168.1.82"] }, ["192.168.1.82"], []), false)
  assert.equal(shouldRenew({ notAfter: new Date(Date.now() + 30 * 86400000).toISOString(), ipAddresses: ["127.0.0.1"] }, ["192.168.1.82"], []), true)
})

test("13-15 failure isolation, setSecureContext smooth rotation and rollback keep root/key untouched", async () => {
  const dir = tmp(), fixture = makeFixtureRoot(dir)
  const rootPem = fs.readFileSync(fixture.crt, "utf8"), keyPem = fs.readFileSync(fixture.key, "utf8")
  const old = issueLeaf({ openssl: BIN, rootCertPath: fixture.crt, keyPath: fixture.key, tlsDir: dir, addresses: ["192.168.1.45"], pin: fixture.pin })
  const next = issueLeaf({ openssl: BIN, rootCertPath: fixture.crt, keyPath: fixture.key, tlsDir: dir, addresses: ["192.168.1.45", "192.168.1.82"], pin: fixture.pin })
  const activated = activateLeaf(dir, fixture.crt, fixture.key, old, null, fixture.pin)
  assert.equal(activated.ok, true)
  const metaPath = path.join(dir, "active-leaf.json")
  const server = https.createServer({ cert: activated.chain, key: keyPem }, (req, res) => res.end(JSON.stringify({ ok: true })))
  const agent = new https.Agent({ ca: rootPem, keepAlive: true })
  try {
    await new Promise((r) => server.listen(0, "127.0.0.1", r))
    const port = server.address().port
    const checkSan = (requiredIp) => (host, cert) => {
      const sans = (cert.subjectaltname || "").match(/(?:IP Address:|IP:)([0-9.]+)/g)?.map((s) => s.replace(/^IP(?: Address)?:/, "")) || []
      return sans.includes(requiredIp) ? undefined : new Error("missing SAN " + requiredIp)
    }
    const getWithRequiredIp = (requiredIp) => new Promise((resolve, reject) => {
      const req = https.get({ host: "127.0.0.1", port, path: "/voice/health", ca: rootPem, agent: false, checkServerIdentity: checkSan(requiredIp) }, (res) => {
        let body = ""; res.on("data", (c) => { body += c }); res.on("end", () => resolve({ status: res.statusCode, body }))
      })
      req.on("error", reject)
    })
    // 旧连接（keep-alive）在轮换前建立，轮换后仍应完成请求。
    const oldReq = () => new Promise((resolve, reject) => {
      https.get({ host: "127.0.0.1", port, path: "/voice/health", agent, checkServerIdentity: checkSan("192.168.1.45") }, (res) => { let b = ""; res.on("data", (c) => { b += c }); res.on("end", () => resolve(b)) }).on("error", reject)
    })
    assert.equal(JSON.parse(await oldReq()).ok, true)
    assert.equal(issueLeaf({ openssl: "", rootCertPath: fixture.crt, keyPath: fixture.key, tlsDir: dir, pin: fixture.pin }).ok, false, "OpenSSL 缺失禁用签发")
    assert.equal(issueLeaf({ openssl: "C:/nonexistent/openssl.exe", rootCertPath: fixture.crt, keyPath: fixture.key, tlsDir: dir, pin: fixture.pin }).ok, false, "OpenSSL 失败禁用签发")
    assert.equal(activateLeaf(dir, fixture.crt, fixture.key, { ...next, chain: "-----BEGIN CERTIFICATE-----\nbroken\n-----END CERTIFICATE-----\n" }, activated.meta).ok, false, "半截输出不切换")
    assert.equal(fs.readFileSync(metaPath, "utf8"), JSON.stringify(activated.meta, null, 2) + "\n")

    const switched = activateLeaf(dir, fixture.crt, fixture.key, next, activated.meta, fixture.pin)
    assert.equal(switched.ok, true, switched.reason)
    assert.equal(applySecureContext(server, switched.chain, keyPem), true)
    assert.equal(JSON.parse(await oldReq()).ok, true, "旧连接仍能完成")
    const fresh = await getWithRequiredIp("192.168.1.82")
    assert.equal(fresh.status, 200, "新 TLS 握手看到新 SAN")
    assert.equal(loadActiveLeaf(dir, fixture.crt, fixture.key, ["192.168.1.82"], fixture.pin).ok, true)
    const rollback = rollbackLeaf(dir, fixture.crt, fixture.key, fixture.pin)
    assert.equal(rollback.ok, true)
    assert.equal(applySecureContext(server, rollback.chain, keyPem), true)
    assert.equal(validateLeaf(rollback.chain, rootPem, keyPem, ["192.168.1.45"], fixture.pin).ok, true)
  } finally {
    agent.destroy()
    try { server.closeAllConnections() } catch {}
    await new Promise((r) => server.close(() => r()))
  }
  assert.equal(sha(REAL_ROOT), "08c5ae1821183fe7cd1a43db4ad991d64cd39f15a11fa0163f798b855d9d8a40")
  assert.equal(sha(REAL_KEY), "4061748c29f95b70863948de95d803855181bec0f8e0883e28b0c638dada51b8")
})

test("16-21 UDP strict schema, source/subnet gate, no sensitive fields, bind/dispose", async () => {
  const socket = new FakeSocket(), logs = []
  const srv = startDiscovery({ port: 17892, getAddresses: () => ["192.168.1.82"], getBridgePort: () => 17891, socketFactory: () => socket, logger: (e) => logs.push(e) })
  assert.equal(await srv.start(), true)
  const rid = "AbCdEfGh12345678_iJkLmN"
  socket.emit("message", validRequest(rid), { address: "192.168.1.23", port: 54321 })
  assert.equal(socket.sent.length, 1)
  const reply = JSON.parse(socket.sent[0].buf.toString("utf8"))
  assert.deepEqual(Object.keys(reply).sort(), [...RESPONSE_FIELDS].sort())
  assert.equal(reply.requestId, rid)
  assert.deepEqual(reply.addresses, ["192.168.1.82"])
  assert.equal(reply.bridgePort, 17891)
  const raw = JSON.stringify(reply)
  for (const bad of ["token", "BEGIN", "C:\\", "profile", "requestId2", "pid", "conversation"]) assert.equal(raw.includes(bad), false)

  const before = socket.sent.length
  const badPackets = [
    Buffer.alloc(0), Buffer.alloc(300, 0x41), Buffer.from("{bad"),
    Buffer.from(JSON.stringify({ protocol: "other", version: 1, type: "request", service: SERVICE_ID, requestId: rid })),
    Buffer.from(JSON.stringify({ protocol: DISCOVERY_PROTOCOL, version: 2, type: "request", service: SERVICE_ID, requestId: rid })),
    Buffer.from(JSON.stringify({ protocol: DISCOVERY_PROTOCOL, version: 1, type: "response", service: SERVICE_ID, requestId: rid })),
    Buffer.from(JSON.stringify({ protocol: DISCOVERY_PROTOCOL, version: 1, type: "request", service: "other", requestId: rid })),
    Buffer.from(JSON.stringify({ protocol: DISCOVERY_PROTOCOL, version: 1, type: "request", service: SERVICE_ID, requestId: "short" })),
    Buffer.from(JSON.stringify({ protocol: DISCOVERY_PROTOCOL, version: 1, type: "request", service: SERVICE_ID, requestId: rid, token: "x" })),
    Buffer.from(JSON.stringify({ protocol: DISCOVERY_PROTOCOL, version: 1, type: "request", service: SERVICE_ID })),
  ]
  for (const p of badPackets) socket.emit("message", p, { address: "192.168.1.23", port: 54321 })
  socket.emit("message", validRequest(), { address: "8.8.8.8", port: 54321 })
  assert.equal(socket.sent.length, before, "非法与跨网段请求无回复")
  assert.equal(srv.stats.rejected, badPackets.length + 1)
  assert.ok(logs.some((e) => e.event === "discovery_reject"))
  assert.equal(parseRequest(validRequest()).ok, true)
  assert.equal(buildResponse(rid, [], 17891), null, "证书未就绪不回复")
  await srv.close()
  assert.equal(socket.closed, true)

  const real = startDiscovery({ port: 0, allowLoopback: true, getAddresses: () => ["127.0.0.2"], getBridgePort: () => 17891 })
  assert.equal(await real.start(), true)
  assert.equal(real.socket.address().family, "IPv4")
  await real.close()

  const busy = dgram.createSocket("udp4")
  await new Promise((r) => busy.bind(0, "0.0.0.0", r))
  const busyPort = busy.address().port, bindLogs = []
  const blocked = startDiscovery({ port: busyPort, getAddresses: () => ["192.168.1.82"], logger: (e) => bindLogs.push(e) })
  assert.equal(await blocked.start(), false, "端口占用只记错误，不影响 HTTPS")
  assert.ok(bindLogs.some((e) => e.event === "discovery_bind_failed"))
  await blocked.close()
  busy.close()
  const rebound = startDiscovery({ port: busyPort, getAddresses: () => ["192.168.1.82"] })
  assert.equal(await rebound.start(), true, "dispose 后可重新绑定")
  await rebound.close()
})

test("22-25 end-to-end verification chain, real scan observation, module line budget", async () => {
  const dir = tmp(), rootPem = fs.readFileSync(REAL_ROOT, "utf8"), keyPem = fs.readFileSync(REAL_KEY, "utf8")
  const leaf = issueLeaf({ openssl: BIN, rootCertPath: REAL_ROOT, keyPath: REAL_KEY, tlsDir: dir, addresses: ["192.168.1.82"], historyIps: ["192.168.1.45"] })
  assert.equal(leaf.ok, true)
  const server = https.createServer({ cert: leaf.chain, key: keyPem }, (req, res) => {
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify({ ok: true, version: "0.6.1", standalone: true, profiles: 7, metrics: { requests: 1 } }))
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const port = server.address().port
  const advertise = buildResponse("AbCdEfGh12345678_iJkLmN", ["192.168.1.82", "192.168.1.99"], 17891)
  const parsed = JSON.parse(advertise.toString("utf8"))
  assert.equal(parseRequest(validRequest(parsed.requestId)).ok, true)
  const verifyChain = (ip, ca, pin, expectedOk) => new Promise((resolve, reject) => {
    https.get({ host: "127.0.0.1", port, path: "/voice/health", ca, agent: false, checkServerIdentity: (h, cert) => {
      const sans = (cert.subjectaltname || "").match(/(?:IP Address:|IP:)([0-9.]+)/g)?.map((s) => s.replace(/^IP(?: Address)?:/, "")) || []
      if (!sans.includes(ip)) return new Error("SAN mismatch")
      if (spkiSha256(new crypto.X509Certificate(cert.raw).publicKey) !== pin) return new Error("pin mismatch")
      return undefined
    } }, (res) => {
      let body = ""; res.on("data", (c) => { body += c }); res.on("end", () => {
        const j = JSON.parse(body)
        resolve(expectedOk ? j.ok === true && j.standalone === true && j.profiles === 7 && !!j.metrics : false)
      })
    }).on("error", () => resolve(false))
  })
  assert.equal(await verifyChain("192.168.1.82", rootPem, EXPECTED_SPKI_PIN, true), true)
  assert.equal(await verifyChain("192.168.1.99", rootPem, EXPECTED_SPKI_PIN, true), false, "缺 SAN 拒绝")
  assert.equal(await verifyChain("192.168.1.82", rootPem, "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", true), false, "错误 pin 拒绝")
  assert.equal(await verifyChain("192.168.1.82", makeFixtureRoot(dir + "/rogue").crt, EXPECTED_SPKI_PIN, true), false, "错误 CA 拒绝")
  server.closeAllConnections()
  await new Promise((r) => server.close(r))

  // 只读真实网卡扫描结果仅记录到输出，不硬编码断言，避免换机变脆。
  console.log("[network] real scan=" + JSON.stringify(listActiveAddresses()))
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO, "architecture", "tools.manifest.json"), "utf8"))
  const files = fs.readdirSync(path.join(HERE, "network")).filter((f) => f.endsWith(".mjs")).map((f) => path.join(HERE, "network", f))
  const lines = files.reduce((n, f) => n + fs.readFileSync(f, "utf8").split("\n").length - (fs.readFileSync(f, "utf8").endsWith("\n") ? 1 : 0), 0)
  assert.ok(lines <= manifest.max_network_module_lines, `network module lines ${lines} > ${manifest.max_network_module_lines}`)
})

test("blockers 1-5: backup without chainPath, no advertise before setSecureContext, fail-safe, real netmask, latest-first history", async () => {
  const dir = tmp(), cleanDirs = [dir]
  try {
  // 1) 连续激活：previous 为第一次链，meta 不含路径，rollback 成功
  const fixture = makeFixtureRoot(dir)
  const leaf1 = issueLeaf({ openssl: BIN, rootCertPath: fixture.crt, keyPath: fixture.key, tlsDir: dir, addresses: ["192.168.1.45"], pin: fixture.pin })
  const leaf2 = issueLeaf({ openssl: BIN, rootCertPath: fixture.crt, keyPath: fixture.key, tlsDir: dir, addresses: ["192.168.1.45", "192.168.1.82"], pin: fixture.pin })
  const a1 = activateLeaf(dir, fixture.crt, fixture.key, leaf1, null, fixture.pin)
  const a2 = activateLeaf(dir, fixture.crt, fixture.key, leaf2, a1.meta, fixture.pin)
  assert.equal(a2.ok, true, a2.reason)
  assert.equal(fs.readFileSync(path.join(dir, "bridge-leaf.previous.pem"), "utf8"), a1.chain)
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "active-leaf.json"), "utf8")).chainPath, undefined)
  assert.equal(rollbackLeaf(dir, fixture.crt, fixture.key, fixture.pin).chain, a1.chain)

  // 2) setSecureContext 失败前不公布新 IP；恢复后可切换
  const iso = tmp(), tlsDir = path.join(iso, "tls"), stateFile = path.join(iso, "runtime", "network-state.json")
  cleanDirs.push(iso)
  fs.mkdirSync(tlsDir, { recursive: true })
  assert.equal(fs.existsSync(path.join(tlsDir, "bridge-key.pem")), false, "测试不复制生产私钥")
  const state = { schema: 1, updatedAt: "", currentAddresses: ["192.168.1.45"], lastSuccessfulAddresses: ["192.168.1.45"], certificate: null }
  const cfg = { port: 17891, discoveryPort: 17912 }
  const logs = []
  let failContext = true
  const fakeServer = { setSecureContext() { if (failContext) throw new Error("reload failed") }, on() {} }
  const rt = await startBridgeNetwork(cfg, { state, stateFile, tlsDir, rootCert: REAL_ROOT, rootKey: REAL_KEY, openssl: BIN, enumerate: () => ["192.168.1.82"], enumerateIfaces: () => [{ address: "192.168.1.82", prefixLength: 24 }], logger: (e) => logs.push(e) })
  const chainPath = path.join(tlsDir, "bridge-leaf-chain.pem")
  const chainBefore = fs.readFileSync(chainPath, "utf8")
  rt.attach(fakeServer)
  rt.refresh()
  assert.ok(logs.some((e) => e.event === "cert_reload_failed"), "记录 cert_reload_failed")
  assert.deepEqual(rt.getAdvertisedAddresses(), [], "setSecureContext 失败不公布新 IP")
  assert.equal(fs.readFileSync(chainPath, "utf8"), chainBefore, "失败不改写活动链")
  failContext = false
  rt.refresh()
  assert.deepEqual(rt.getAdvertisedAddresses(), ["192.168.1.82"], "成功后公布新 IP")
  rt.dispose()

  // 3) 缺根/私钥与 prepare 异常：安全禁用，不杀语音桥，不改配置
  const cfg2 = { port: 17891, tlsCert: "keep.pem", tlsKey: "keep.key" }
  const r1 = await startBridgeNetwork(cfg2, { rootCert: path.join(iso, "missing.crt"), rootKey: path.join(iso, "missing.key"), logger: () => {} })
  assert.equal(cfg2.tlsCert, "keep.pem")
  assert.equal(r1.getAdvertisedAddresses().length, 0)
  r1.attach({ on() {} })
  const r2 = await startBridgeNetwork({ ...cfg2 }, { state, stateFile, tlsDir, rootCert: REAL_ROOT, rootKey: REAL_KEY, enumerate: () => { throw new Error("probe exploded") }, logger: () => {} })
  assert.equal(r2.getState(), null)
  r2.attach({ on() {} })
  r2.dispose()

  // 4) 真实掩码来源判断
  assert.equal(isLocalSource("192.168.1.23", [{ address: "192.168.1.82", prefixLength: 24 }]), true)
  assert.equal(isLocalSource("10.1.2.3", [{ address: "10.1.0.1", prefixLength: 16 }]), true)
  assert.equal(isLocalSource("10.2.2.3", [{ address: "10.1.0.1", prefixLength: 16 }]), false)
  assert.equal(isLocalSource("172.16.5.4", [{ address: "172.16.4.1", prefixLength: 22 }]), true)
  assert.equal(isLocalSource("172.16.8.1", [{ address: "172.16.4.1", prefixLength: 22 }]), false)
  assert.deepEqual(listActiveInterfaces({ eth: [{ family: "IPv4", address: "10.1.0.1", cidr: "10.1.0.1/16", internal: false }] }), [{ address: "10.1.0.1", prefixLength: 16 }])

  // 5) 最近成功地址最新在前，不被数值排序打乱
  const histState = { schema: 1, updatedAt: "", currentAddresses: ["192.168.1.82"], lastSuccessfulAddresses: ["192.168.1.45"], certificate: null }
  const rt3 = await startBridgeNetwork({ port: 17891, discoveryPort: 17913 }, { state: histState, stateFile, tlsDir, rootCert: REAL_ROOT, rootKey: REAL_KEY, openssl: BIN, enumerate: () => ["192.168.1.82"], logger: () => {} })
  let secureHandler
  rt3.attach({ on(ev, fn) { if (ev === "secureConnection") secureHandler = fn }, setSecureContext() {} })
  secureHandler({ localAddress: "192.168.1.82" })
  assert.deepEqual(rt3.getState().lastSuccessfulAddresses, ["192.168.1.82", "192.168.1.45"])
  secureHandler({ localAddress: "192.168.1.45" })
  assert.deepEqual(rt3.getState().lastSuccessfulAddresses, ["192.168.1.45", "192.168.1.82"])
  rt3.dispose()
  } finally {
    for (const d of cleanDirs) fs.rmSync(d, { recursive: true, force: true })
  }
})

test("last fixes: attach fallback uses previous leaf, rollback syncs active/state/advertised", async () => {
  const dir = tmp()
  try {
    const tlsDir = path.join(dir, "tls"), stateFile = path.join(dir, "runtime", "network-state.json")
    fs.mkdirSync(tlsDir, { recursive: true })
    const leaf1 = issueLeaf({ openssl: BIN, rootCertPath: REAL_ROOT, keyPath: REAL_KEY, tlsDir, addresses: ["192.168.1.45"] })
    const leaf2 = issueLeaf({ openssl: BIN, rootCertPath: REAL_ROOT, keyPath: REAL_KEY, tlsDir, addresses: ["192.168.1.45", "192.168.1.82"] })
    const a1 = activateLeaf(tlsDir, REAL_ROOT, REAL_KEY, leaf1, null)
    const a2 = activateLeaf(tlsDir, REAL_ROOT, REAL_KEY, leaf2, a1.meta)
    assert.equal(a2.ok, true, a2.reason)
    const state = { schema: 1, updatedAt: "", currentAddresses: ["192.168.1.45", "192.168.1.82"], lastSuccessfulAddresses: ["192.168.1.45"], certificate: null }
    let currentContext = ""
    const fakeServer = {
      on() {},
      setSecureContext(ctx) {
        if (ctx.cert === a2.chain) throw new Error("new leaf rejected")
        currentContext = ctx.cert
      },
    }
    const rt = await startBridgeNetwork({ port: 17891, discoveryPort: 17914 }, { state, stateFile, tlsDir, rootCert: REAL_ROOT, rootKey: REAL_KEY, openssl: "", enumerate: () => ["192.168.1.45", "192.168.1.82"], enumerateIfaces: () => ["192.168.1.45", "192.168.1.82"].map((address) => ({ address, prefixLength: 24 })), logger: () => {} })
    rt.attach(fakeServer)
    assert.equal(currentContext, a1.chain, "attach 回退到上一张叶证书")
    assert.deepEqual(rt.getAdvertisedAddresses().sort(), ["192.168.1.45"], "按上一张叶证书 SAN 公布地址")
    assert.equal(rt.getState().certificate.serial, certInfo(a1.chain).serial)
    assert.equal(rt.rollback(), true)
    assert.equal(currentContext, a1.chain)
    assert.equal(rt.getState().certificate.serial, certInfo(a1.chain).serial)
    assert.deepEqual(rt.getAdvertisedAddresses().sort(), ["192.168.1.45"])
    rt.dispose()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
