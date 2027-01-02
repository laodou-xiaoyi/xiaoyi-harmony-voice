// 内部网络控制平面：证书准备、setSecureContext 平滑轮换、局域网状态与 UDP 发现编排。
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { listActiveAddresses, isRfc1918, sortIps } from "./addresses.mjs"
import { findOpenssl, loadActiveLeaf, issueLeaf, activateLeaf, rollbackLeaf, applySecureContext, shouldRenew, writeAtomic, certInfo } from "./certificates.mjs"
import { startDiscovery } from "./discovery.mjs"
const BASE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const TLS_DIR = path.join(BASE, "tls"), STATE_FILE = path.join(BASE, "runtime", "network-state.json")
const ROOT_CERT = path.join(TLS_DIR, "bridge-cert.pem"), ROOT_KEY = path.join(TLS_DIR, "bridge-key.pem"), POLL_MS = 10000

function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"))
    return { schema: 1, updatedAt: s.updatedAt || "", currentAddresses: sortIps(s.currentAddresses || []), lastSuccessfulAddresses: sortIps(s.lastSuccessfulAddresses || []).slice(-4), certificate: s.certificate || null }
  } catch { return { schema: 1, updatedAt: "", currentAddresses: [], lastSuccessfulAddresses: [], certificate: null } }
}
function saveState(state) {
  try { fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true }); writeAtomic(STATE_FILE, JSON.stringify(state, null, 2) + "\n"); return true } catch { return false }
}
const metaOf = (i) => ({ serial: i.serial, notBefore: i.notBefore, notAfter: i.notAfter, ipAddresses: i.ipAddresses, spkiSha256: i.spkiSha256 })

export async function startBridgeNetwork(config = {}, deps = {}) {
  const state = deps.state || loadState()
  const openssl = deps.openssl !== undefined ? deps.openssl : findOpenssl(config)
  const rootInfo = certInfo(fs.readFileSync(ROOT_CERT, "utf8"))
  const enumerate = deps.enumerate || listActiveAddresses, now = deps.now || Date.now
  let active = loadActiveLeaf(TLS_DIR, ROOT_CERT, ROOT_KEY, [...state.currentAddresses, ...state.lastSuccessfulAddresses])
  let server = null, discovery = null, timer = null, advertisedIps = [], activeChain = ""
  const prepare = () => {
    const addresses = enumerate()
    if (!active.ok || shouldRenew(active.meta, addresses, state.lastSuccessfulAddresses, now())) {
      const issued = issueLeaf({ openssl, rootCertPath: ROOT_CERT, keyPath: ROOT_KEY, tlsDir: TLS_DIR, addresses, historyIps: state.lastSuccessfulAddresses, now: now() })
      if (issued.ok) {
        const switched = activateLeaf(TLS_DIR, ROOT_CERT, ROOT_KEY, issued, active.meta)
        if (switched.ok) active = { ok: true, chain: switched.chain, key: switched.key, meta: switched.meta, info: switched.info }
      } else if (active.ok) return { changed: false, addresses }
    }
    const changed = state.currentAddresses.join(",") !== addresses.join(",")
    const certChanged = active.ok && active.chain !== activeChain
    if (changed) {
      state.currentAddresses = addresses
      state.updatedAt = new Date(now()).toISOString()
      if (active.ok) state.certificate = metaOf(active.info)
      saveState(state)
    }
    const covered = active.ok ? active.info.ipAddresses : rootInfo.ipAddresses
    advertisedIps = addresses.filter((ip) => covered.includes(ip)).slice(0, 8)
    if (server && certChanged && applySecureContext(server, active.chain, active.key)) activeChain = active.chain
    return { changed, addresses }
  }
  prepare()
  config.tlsCert = (active.ok ? path.join(TLS_DIR, "bridge-leaf-chain.pem") : ROOT_CERT).replace(/\\/g, "/")
  config.tlsKey = ROOT_KEY.replace(/\\/g, "/")
  const runtime = {
    attach(srv) {
      server = srv
      srv.on("secureConnection", (socket) => {
        const ip = socket.localAddress
        if (!isRfc1918(ip)) return
        const next = sortIps([...state.lastSuccessfulAddresses, ip]).slice(-4)
        if (next.join(",") !== state.lastSuccessfulAddresses.join(",")) { state.lastSuccessfulAddresses = next; saveState(state) }
      })
      if (active.ok && applySecureContext(srv, active.chain, active.key)) activeChain = active.chain
      discovery = startDiscovery({ port: Number(config.discoveryPort) || 17892, getAddresses: () => advertisedIps, getBridgePort: () => Number(config.port) || 17891, logger: (e) => console.log("[xiaoyi-network] " + JSON.stringify(e)) })
      discovery.start()
      timer = setInterval(() => { try { prepare() } catch {} }, POLL_MS)
      timer.unref()
    },
    dispose() { if (timer) clearInterval(timer); if (discovery) discovery.close(); timer = null; discovery = null; server = null },
    getAdvertisedAddresses: () => advertisedIps.slice(),
    getState: () => state,
    refresh: prepare,
    rollback() { if (!server) return false; const back = rollbackLeaf(TLS_DIR, ROOT_CERT, ROOT_KEY); return applySecureContext(server, back.chain, fs.readFileSync(ROOT_KEY, "utf8")) },
  }
  config.networkRuntime = runtime
  return runtime
}
