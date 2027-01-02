// 门4真实入口断言：旧地址先试失败后仍发现、完整验证后切换并显示、持久化新地址、路径与迁移边界、通知 spawn。
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const read = (rel) => fs.readFileSync(path.join(repo, rel), "utf8")
const va = read("android/app/src/main/java/com/k2fsa/sherpa/onnx/VoiceActivity.kt"), kd = read("android/app/src/main/java/com/k2fsa/sherpa/onnx/bridge/BridgeDiscovery.kt")
const index = read("app/entry/src/main/ets/pages/Index.ets"), sec = read("app/entry/src/main/ets/common/BridgeSecurity.ets"), disc = read("app/entry/src/main/ets/common/BridgeDiscovery.ets"), notice = read("pc_bridge/notify/notice.mjs")
const slice = (s, from, n) => s.slice(s.indexOf(from), s.indexOf(from) + n)
const span = (s, from, to) => s.slice(s.indexOf(from), s.indexOf(to))
test("门4 Android：bridge.txt 先试、失败仍发现、完整验证后切换并更新 bridge.txt（保留 token）与状态", () => {
  const load = span(va, "private fun loadBridgeConfig", "private fun isAllowedBridgeUrl"), fail = slice(va, "private fun onBridgeFailure", 2400), upd = span(va, "private fun updateBridgeTxt", "private fun probeBridgeAsync")
  assert.ok(/bridgeBase = candidate; bridgeManualUrl = candidate; manualUrl = candidate/.test(load), "bridge.txt 地址未标记并先尝试")
  assert.ok(load.includes("xiaoyi-bridge-state.json") && load.includes("startupAutoUrl(st)"), "未从自动状态恢复")
  assert.ok(!fail.includes("bridgeManualUrl != null") && /if \(n < 2 \|\| activityExiting/.test(fail), "手动地址不应阻断发现")
  assert.ok(fail.includes("fs.write(fs.read().copy(manualIp = curIp))") && fail.includes("val res = ctl.onHealthResult(false, rid)") && fail.includes("if (!res.switched || activityExiting || discoveryStop) return@Thread"), "发现切换未走完整验证结果")
  assert.ok(fail.includes("updateBridgeTxt(res.nextIp)") && fail.includes('bridgeBase = "https://" + res.nextIp'), "切换后未更新地址")
  assert.ok(upd.includes("lines[0] = url") && upd.includes("bridge.txt.bak") && upd.includes("bridge.txt.tmp") && upd.includes('lines.joinToString("\\n")'), "bridge.txt 更新未保留其余行/备份")
  assert.ok(fail.includes("原地址不可用，已自动验证并切换到 ") && upd.includes("renameTo(f)") && upd.includes('copyTo(f, true)'), "Android 切换未显示结果或 bridge.txt 失败时未恢复备份")
  assert.ok(!va.includes("if (!activityExiting && bridgeManualUrl == null)"), "健康探测仍不持久化验证地址")
})
test("门4 Android API24：不引用 java.util.Base64，纯 Kotlin RFC4648 编码器存在", () => {
  assert.ok(!kd.includes("java.util.Base64") && !/Base64\.get/.test(kd), "BridgeDiscovery.kt 仍引用 java.util.Base64")
  assert.ok(kd.includes("fun base64Encode(data: ByteArray): String") && kd.includes("base64Encode(MessageDigest.getInstance"), "缺少纯 Kotlin Base64 编码器")
  assert.ok(kd.includes("val switched = nextIp != current") && kd.includes('manualIp = if (s.manualIp.isNotEmpty()) nextIp else ""'), "Controller 不允许验证后替换手动地址")
})
test("门4 鸿蒙：旧 bridgeUrl 仅作保存地址，失败后仍发现，完整验证后切换并显示结果、持久化新地址", () => {
  const load = span(index, "private loadConfig", "private saveBridgeSettings"), st = span(index, "private saveBridgeState", "private async probeBridge"), hf = slice(index, "private async onBridgeFailure", 2400)
  assert.ok(load.includes("p.hasSync('bridgeManualUrl')") && !load.includes("putSync('bridgeManualUrl'"), "旧版 bridgeUrl 不应迁移成手动锁")
  assert.ok(load.includes("if (mu && this.isAllowedBridgeUrl(mu)) { this.bridgeManual = mu; this.bridge = mu; }"), "新版手动地址未优先")
  assert.ok(st.includes("p.putSync('bridgeUrl', url)") && st.includes("p.putSync('lastVerifiedIp', ip)"), "saveBridgeState 未持久化新地址")
  assert.ok(st.includes("if (p.hasSync('bridgeManualUrl')) { p.putSync('bridgeManualUrl', url); this.bridgeManual = url; }"), "手动字段未同步新地址")
  assert.ok(!hf.includes("if (this.bridgeManual !== '' || this.bridgeFailures < 2"), "手动地址仍阻断发现")
  assert.ok(hf.includes("companionOrder(this.bridgeManual || bridgeIpOf(this.bridge), saved, COMPANION_KNOWN_IPS, discovered)"), "候选顺序未先试当前/手动地址")
  assert.ok(hf.includes("if ((await verifyCompanionHealth(order[i], {})).ok)") && hf.includes("this.bridge = url; this.saveBridgeState(next)"), "切换未基于完整校验结果")
  assert.ok(hf.includes("原地址不可用，已自动验证并切换到 ") && hf.includes("this.status = this.bridgeNote"), "切换结果未在界面明确显示")
})
test("固定地址只严格看 https+RFC1918+17891，允许 /voice/... path/query，拒绝错端口/伪装", () => {
  assert.ok(kd.includes('u.scheme == "https" && u.port == BRIDGE_PORT && isRfc1918(u.host) && Regex("(?i)^https://[^/?#@]+:17891($|[/?#])")'), "Android 固定地址规则未只校验 scheme/host/port")
  assert.ok(!kd.includes("u.path.isNullOrEmpty()") && !va.includes("u.path.isNullOrEmpty()"), "Android 仍要求空 path")
  assert.ok(va.includes("private fun isPinnedBridgeUrl(url: String): Boolean = BridgeDiscovery.isPinnedLanUrl(url)") && va.includes("if (isPinnedBridgeUrl(url)) conn.sslSocketFactory = bridgeSslFactory") && va.includes("val ip = pinnedIp(conn.url.toString()) ?: return"), "VoiceActivity 未按完整 URL 挂 CA/pin")
  assert.ok(index.includes("private withTls(url: string, opts: http.HttpRequestOptions)") && index.includes("if (isPinnedBridgeUrl(url)) {\n      opts.caData = DEFAULT_BRIDGE_CA_PEM;"), "鸿蒙 withTls 未按完整 URL 设置 CA/pin")
  assert.ok(sec.includes("^https:\\/\\/([^/?#@:\\s]+):17891($|[/?#])") && !sec.includes("17891$") && !sec.includes("BRIDGE_CANDIDATES.some(v => url.indexOf(v) === 0)"), "鸿蒙固定地址匹配不严格")
  assert.ok(disc.includes("^https:\\/\\/([^/?#@:\\s]+):17891($|[/?#])"), "bridgeIpOf 未同步严格解析完整 URL")
})
test("前导零 IP 拒绝：鸿蒙规范八位组正则，手动保存与设置页入口", () => {
  assert.ok(!sec.includes("const PRIVATE_IP") && sec.includes("const OCTET: RegExp = /^(0|[1-9]\\d{0,2})$/;") && sec.includes("OCTET.test(s)"), "未用规范八位组正则拒绝前导零")
  const set = slice(index, "private saveBridgeSettings", 1400)
  assert.ok(set.includes("this.bridgeManual = url;") && set.includes("p.putSync('bridgeManualUrl', url)"), "保存桥设置未写手动字段")
})
test("通知：spawn 注册 error 监听，只在 spawn 成功后保存已提示 key", () => {
  const spawnIdx = notice.indexOf("child = spawn("), recordIdx = notice.indexOf('child.once("spawn"')
  assert.ok(spawnIdx > 0 && recordIdx > spawnIdx && /child\.on\("error"/.test(notice) && notice.includes("recordKey") && !notice.slice(spawnIdx, recordIdx).includes("saveNotified("), "spawn/error/recordKey 缺失或顺序异常")
})
