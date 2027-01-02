// 门 3：证明两端真实入口已引用并调用自动发现实现，并断言独立子系统行数预算。
// 共享 Node 只做契约测试；这里只做源码级接入断言，不替代手机实现。
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, "..", "..")
const read = (rel) => fs.readFileSync(path.join(repo, rel), "utf8")
const countLines = (rel) => {
  const text = read(rel)
  if (text.length === 0) return 0
  const parts = text.replace(/\r\n/g, "\n").split("\n")
  return parts[parts.length - 1] === "" ? parts.length - 1 : parts.length
}
const walk = (dir, exts, skip = []) => {
  const out = []
  for (const name of fs.readdirSync(path.join(repo, dir))) {
    const rel = path.posix.join(dir, name)
    if (skip.includes(name)) continue
    if (fs.statSync(path.join(repo, rel)).isDirectory()) out.push(...walk(rel, exts, skip))
    else if (exts.includes(path.extname(name))) out.push(rel)
  }
  return out
}
const sum = (files) => files.reduce((n, f) => n + countLines(f), 0)

test("harmony Index.ets 真实引用并调用自动发现实现", () => {
  const index = read("app/entry/src/main/ets/pages/Index.ets")
  const disc = read("app/entry/src/main/ets/common/BridgeDiscovery.ets")
  // 真实 ArkTS UDP + HTTPS 实现存在且未降级
  for (const token of [
    "socket.constructUDPSocketInstance()",
    "broadcast: true",
    "udp!.on('message'",
    "udp.send({",
    "udp.close()",
    "opts.caData = DEFAULT_BRIDGE_CA_PEM",
    "certificatePinning: { publicKeyHash: DEFAULT_BRIDGE_PUBLIC_KEY_PIN, hashAlgorithm: 'SHA-256' }",
  ]) assert.ok(disc.includes(token), `BridgeDiscovery.ets 缺少真实实现片段: ${token}`)
  // 入口引用并调用
  for (const call of ["companionDiscover(", "companionRequestId(", "verifyCompanionHealth(", "companionOrder(", "bridgeIpOf("]) {
    assert.ok(index.includes(call), `Index.ets 未调用 ${call}`)
  }
  assert.ok(index.includes("import { COMPANION_KNOWN_IPS, bridgeIpOf, companionDiscover, companionRequestId, verifyCompanionHealth, companionOrder } from '../common/BridgeDiscovery'"))
  // 失败阈值 2 后才启动发现；aboutToDisappear 关闭 UDP
  assert.ok(/bridgeFailures\s*<\s*2/.test(index), "缺少连续失败阈值 2")
  assert.ok(/aboutToDisappear\(\)[\s\S]{0,400}udpSocket\.close\(\)/.test(index), "aboutToDisappear 未关闭 UDP")
  assert.ok(index.includes("cancelled: (): boolean => this.pageDisposed || this.bridgeCancelled"))
})

test("android VoiceActivity 真实引用并调用 BridgeDiscovery/BridgeUdp，同一次 TLS 连接校验", () => {
  const va = read("android/app/src/main/java/com/k2fsa/sherpa/onnx/VoiceActivity.kt")
  const kd = read("android/app/src/main/java/com/k2fsa/sherpa/onnx/bridge/BridgeDiscovery.kt")
  const ku = read("android/app/src/main/java/com/k2fsa/sherpa/onnx/bridge/BridgeUdp.kt")
  for (const token of ["object BridgeDiscovery", "fun pinnedSslFactory", "fun verifyHealthOnce", "spkiSha256(cert) != pin", "certCoversIp(cert, ip)", "isXiaoyiHealth("]) {
    assert.ok(kd.includes(token), `BridgeDiscovery.kt 缺少: ${token}`)
  }
  assert.ok(ku.includes("DatagramSocket") && ku.includes("broadcast = true"), "BridgeUdp.kt 未使用真实广播")
  for (const call of ["BridgeDiscovery.verifyHealthOnce(", "BridgeDiscovery.randomRequestId(", "BridgeUdp.discover(", "BridgeDiscovery.Controller(", "BridgeDiscovery.pinnedSslFactory("]) {
    assert.ok(va.includes(call), `VoiceActivity.kt 未调用 ${call}`)
  }
  // 同一受控连接：sslSocketFactory 与证书校验发生在同一个 openConnection 返回的 conn 上
  const openFn = va.slice(va.indexOf("private fun openBridgeConnection"), va.indexOf("private fun openBridgeConnection") + 1500)
  assert.ok(openFn.includes("conn.sslSocketFactory = bridgeSslFactory"), "openBridgeConnection 未挂载固定 CA/pin 的 SSLSocketFactory")
  const verifyFn = va.slice(va.indexOf("private fun verifyBridgePin"), va.indexOf("private fun verifyBridgePin") + 1600)
  assert.ok(verifyFn.includes("serverCertificates"), "verifyBridgePin 未从同一连接读取证书")
  assert.ok(verifyFn.includes("SPKI_PIN") && verifyFn.includes("certCoversIp"), "verifyBridgePin 未校验 SPKI 与 SAN")
  // 后台线程发现，不阻塞主线程；销毁时停止
  assert.ok(va.includes('"xiaoyi-bridge-discover"'), "发现未放在后台线程")
  assert.ok(/onDestroy\(\)[\s\S]{0,600}discoveryStop\s*=\s*true/.test(va), "onDestroy 未停止发现")
})

test("独立子预算：pc_bridge/notify/ 与安卓 Kotlin 子系统各自限行，不放宽网络模块预算", () => {
  const manifest = JSON.parse(read("architecture/tools.manifest.json"))
  assert.equal(manifest.max_network_module_lines, 360, "max_network_module_lines 不得放宽")
  assert.equal(manifest.max_operator_tools, 17)
  assert.equal(manifest.max_http_routes, 10)
  assert.equal(manifest.max_target_profiles, 7)
  assert.equal(manifest.max_main_lines_after_10_percent_reduction, 8562, "主链上限不得放宽")
  const notify = sum(walk("pc_bridge/notify", [".mjs", ".ps1"]))
  assert.ok(notify > 0 && notify <= 480, `pc_bridge/notify 行数超预算: ${notify}`)
  const kotlin = sum(walk("android/app/src/main/java/com/k2fsa/sherpa/onnx", [".kt"]))
  assert.ok(kotlin > 0 && kotlin <= 4400, `安卓 Kotlin 行数超预算: ${kotlin}`)
  // 安卓门 3 新增的 bridge 模块单独限行
  const bridgeKt = sum(walk("android/app/src/main/java/com/k2fsa/sherpa/onnx/bridge", [".kt"]))
  assert.ok(bridgeKt > 0 && bridgeKt <= 400, `android bridge 模块行数超预算: ${bridgeKt}`)
  // 主链按 verify.ps1 同口径统计：voice_bridge 顶层 js/mjs/ps1（非 test-*）+ pc_bridge 顶层 py/ps1/cmd + app 下 ets/ts
  const main = [
    ...walk("voice_bridge", [".js", ".mjs", ".ps1"], ["node_modules"]).filter((f) => f.split("/").length === 2 && !path.posix.basename(f).startsWith("test-")),
    ...walk("pc_bridge", [".py", ".ps1", ".cmd"]).filter((f) => f.split("/").length === 2),
    ...walk("app", [".ets", ".ts"], ["build", "oh_modules"]),
  ]
  assert.ok(main.length > 10)
  const mainLines = main.reduce((n, f) => n + countLines(f), 0)
  assert.ok(mainLines <= 8562, `主链超预算: ${mainLines}`)
})
