// 内部网络控制平面：证书准备、setSecureContext 平滑轮换、局域网状态与 UDP 发现编排。
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { listActiveInterfaces, listActiveAddresses, isRfc1918, sortIps } from "./addresses.mjs"
import { findOpenssl, loadActiveLeaf, issueLeaf, activateLeaf, rollbackLeaf, applySecureContext, shouldRenew, writeAtomic, certInfo } from "./certificates.mjs"
import { startDiscovery } from "./discovery.mjs"
import { evaluateNotice } from "../../pc_bridge/notify/notice.mjs"
const BASE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const TLS_DIR = path.join(BASE, "tls"), STATE_FILE = path.join(BASE, "runtime", "network-state.json")
const ROOT_CERT = path.join(TLS_DIR, "bridge-cert.pem"), ROOT_KEY = path.join(TLS_DIR, "bridge-key.pem"), POLL_MS = 10000
const log = (e) => console.log("[xiaoyi-network] " + JSON.stringify(e))
const metaOf = (i) => ({ serial: i.serial, notBefore: i.notBefore, notAfter: i.notAfter, ipAddresses: i.ipAddresses, spkiSha256: i.spkiSha256 })

function loadState(stateFile) {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile, "utf8"))
    return { schema: 1, updatedAt: s.updatedAt || "", currentAddresses: sortIps(s.currentAddresses || []), lastSuccessfulAddresses: Array.from(new Set((s.lastSuccessfulAddresses || []).filter(isRfc1918))).slice(0, 4), certificate: s.certificate || null }
  } catch { return { schema: 1, updatedAt: "", currentAddresses: [], lastSuccessfulAddresses: [], certificate: null } }
}
function saveState(state, stateFile) {
  try { fs.mkdirSync(path.dirname(stateFile), { recursive: true }); writeAtomic(stateFile, JSON.stringify(state, null, 2) + "\n"); return true } catch { return false }
}
function noopRuntime(config, reason, logger) {
  logger({ event: "network_disabled", reason })
  const rt = { attach() {}, dispose() {}, getAdvertisedAddresses: () => [], getState: () => null, refresh: () => ({ changed: false, addresses: [] }), rollback: () => false }
  config.networkRuntime = rt
  return rt
}

export async function startBridgeNetwork(config = {}, deps = {}) {
  const tlsDir = deps.tlsDir || TLS_DIR, rootCert = deps.rootCert || ROOT_CERT, rootKey = deps.rootKey || ROOT_KEY
  const stateFile = deps.stateFile || STATE_FILE, logger = deps.logger || log
  try {
    if (!deps.state && (!fs.existsSync(rootCert) || !fs.existsSync(rootKey))) return noopRuntime(config, "missing_root_or_key", logger)
    const state = deps.state || loadState(stateFile)
    const openssl = deps.openssl !== undefined ? deps.openssl : findOpenssl(config)
    const rootInfo = certInfo(fs.readFileSync(rootCert, "utf8"))
    const enumerate = deps.enumerate || listActiveAddresses, enumerateIfaces = deps.enumerateIfaces || listActiveInterfaces, now = deps.now || Date.now
    let active = loadActiveLeaf(tlsDir, rootCert, rootKey, [...state.currentAddresses, ...state.lastSuccessfulAddresses])
    let server = null, discovery = null, timer = null, advertisedIps = [], activeInterfaces = []
    const computeAdvertised = () => {
      const covered = active.ok ? active.info.ipAddresses : rootInfo.ipAddresses
      return state.currentAddresses.filter((ip) => covered.includes(ip)).slice(0, 8)
    }
    const applyCandidate = (issued) => {
      if (server && !applySecureContext(server, issued.chain, fs.readFileSync(rootKey, "utf8"))) {
        logger({ event: "cert_reload_failed", reason: "setSecureContext failed" })
        return false
      }
      const switched = activateLeaf(tlsDir, rootCert, rootKey, issued, active.meta)
      if (!switched.ok) { if (server && active.ok) applySecureContext(server, active.chain, active.key); logger({ event: "cert_reload_failed", reason: switched.reason }); return false }
      active = { ok: true, chain: switched.chain, key: switched.key, meta: switched.meta, info: switched.info }
      return true
    }
    const prepare = () => {
      const addresses = enumerate()
      const changed = state.currentAddresses.join(",") !== addresses.join(",")
      state.currentAddresses = addresses
      activeInterfaces = enumerateIfaces().filter((i) => addresses.includes(i.address))
      let issued = null
      if (!active.ok || shouldRenew(active.meta, addresses, state.lastSuccessfulAddresses, now())) {
        const candidate = issueLeaf({ openssl, rootCertPath: rootCert, keyPath: rootKey, tlsDir, addresses, historyIps: state.lastSuccessfulAddresses, now: now() })
        if (candidate.ok) issued = candidate
      }
      if (issued) applyCandidate(issued)
      if (changed) {
        state.updatedAt = new Date(now()).toISOString()
        if (active.ok) state.certificate = metaOf(active.info)
        saveState(state, stateFile)
        if (!deps.state) { try { evaluateNotice(state) } catch {} }
      }
      advertisedIps = computeAdvertised()
      return { changed, addresses, certChanged: !!issued && active.ok }
    }
    prepare()
    config.tlsCert = (active.ok ? path.join(tlsDir, "bridge-leaf-chain.pem") : rootCert).replace(/\\/g, "/")
    config.tlsKey = rootKey.replace(/\\/g, "/")
    const runtime = {
      attach(srv) {
        server = srv
        srv.on("secureConnection", (socket) => {
          const ip = socket.localAddress
          if (!isRfc1918(ip)) return
          const next = Array.from(new Set([ip, ...state.lastSuccessfulAddresses])).slice(0, 4)
          if (next.join(",") !== state.lastSuccessfulAddresses.join(",")) { state.lastSuccessfulAddresses = next; saveState(state, stateFile) }
        })
        let reloadOk = true
        if (active.ok && !applySecureContext(srv, active.chain, active.key)) {
          logger({ event: "cert_reload_failed", reason: "attach setSecureContext failed" })
          const back = rollbackLeaf(tlsDir, rootCert, rootKey), key = fs.readFileSync(rootKey, "utf8")
          active = back.ok ? { ok: true, chain: back.chain, key, meta: back.meta, info: certInfo(back.chain) } : { ok: false, chain: back.chain, key, meta: null, info: rootInfo }
          reloadOk = applySecureContext(srv, back.chain, key)
          if (!reloadOk) active = { ok: false, chain: "", key, meta: null, info: rootInfo }
        }
        if (reloadOk) { state.certificate = active.ok ? metaOf(active.info) : null; saveState(state, stateFile) }
        advertisedIps = reloadOk ? computeAdvertised() : []
        discovery = startDiscovery({ port: Number(config.discoveryPort) || 17892, getAddresses: () => advertisedIps, getSources: () => activeInterfaces, getBridgePort: () => Number(config.port) || 17891, logger })
        discovery.start()
        timer = setInterval(() => { try { prepare() } catch (e) { logger({ event: "network_poll_failed", reason: e.code || "error" }) } }, POLL_MS)
        timer.unref()
      },
      dispose() { if (timer) clearInterval(timer); if (discovery) discovery.close(); timer = null; discovery = null; server = null },
      getAdvertisedAddresses: () => advertisedIps.slice(),
      getState: () => state,
      refresh: prepare,
      rollback() {
        if (!server) return false
        const back = rollbackLeaf(tlsDir, rootCert, rootKey), key = fs.readFileSync(rootKey, "utf8")
        if (!applySecureContext(server, back.chain, key)) return false
        active = back.ok ? { ok: true, chain: back.chain, key, meta: back.meta, info: certInfo(back.chain) } : { ok: false, chain: back.chain, key, meta: null, info: rootInfo }
        state.certificate = back.ok ? metaOf(back.meta) : null
        state.updatedAt = new Date(now()).toISOString()
        saveState(state, stateFile)
        advertisedIps = computeAdvertised()
        return true
      },
    }
    config.networkRuntime = runtime
    return runtime
  } catch (e) {
    return noopRuntime(config, e.code || "network_error", logger)
  }
}
