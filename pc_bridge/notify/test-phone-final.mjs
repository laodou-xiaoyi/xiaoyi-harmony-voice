// 门3终审真实入口断言（源级，不替代手机实现）：手动优先、重启恢复、API24 Base64、前导零 IP、通知 spawn、固定地址 path、hasSync 迁移。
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
test("终审1/2 Android：bridge.txt 任何合法地址都手动且失败不发现；无 bridge.txt 恢复最后验证 .82", () => {
  const load = slice(va, "private fun loadBridgeConfig", 2400), fail = slice(va, "private fun onBridgeFailure", 1600)
  assert.ok(/bridgeBase = candidate[\s\S]{0,160}bridgeManualUrl = candidate/.test(load) && !va.includes("if (!isPinnedBridgeUrl(candidate)) bridgeManualUrl"), "bridge.txt 地址未一律标手动")
  assert.ok(load.includes("xiaoyi-bridge-state.json") && load.includes("startupAutoUrl(st)"), "未从自动状态恢复")
  assert.ok(/val manual = bridgeManualUrl[\s\S]{0,260}if \(manual != null \|\|/.test(fail) && fail.includes("if (!res.switched || bridgeManualUrl != null") && va.includes("if (!activityExiting && bridgeManualUrl == null)"), "手动守卫/自动状态写入口缺失")
  assert.ok(kd.includes('if (isRfc1918(st.lastVerifiedIp)) return "https://" + st.lastVerifiedIp + ":" + BRIDGE_PORT'), "lastVerifiedIp 未恢复为 https://<ip>:17891")
  assert.ok(kd.includes("if (isRfc1918(st.manualIp)) return"), "manualIp 未优先恢复")
})
test("终审3 Android API24：不引用 java.util.Base64，纯 Kotlin RFC4648 编码器存在", () => {
  assert.ok(!kd.includes("java.util.Base64") && !/Base64\.get/.test(kd), "BridgeDiscovery.kt 仍引用 java.util.Base64")
  assert.ok(kd.includes("fun base64Encode(data: ByteArray): String") && kd.includes("base64Encode(MessageDigest.getInstance"), "缺少纯 Kotlin Base64 编码器")
})
test("终审1/4 鸿蒙：手动 URL 持久化 bridgeManualUrl 并优先，前导零 IP 拒绝", () => {
  assert.ok(/this\.bridgeManual = url;[\s\S]{0,420}p\.putSync\('bridgeManualUrl', url\)/.test(index), "saveBridgeSettings 未持久化手动 URL")
  assert.ok(!index.includes("this.bridgeManual = isPinnedBridgeUrl(url) ? '' : url"), "saveBridgeSettings 仍清空私网手动标记")
  assert.ok(index.includes("p.hasSync('bridgeManualUrl')") && index.includes("p.getSync('bridgeManualUrl', '')"), "loadConfig 未读独立手动字段")
  assert.ok(index.includes("if (mu && this.isAllowedBridgeUrl(mu)) { this.bridgeManual = mu; this.bridge = mu; }"), "手动地址未优先")
  const st = slice(index, "private saveBridgeState", 500), hf = slice(index, "private async onBridgeFailure", 2200)
  assert.ok(st.includes("p.putSync('lastVerifiedIp', ip)") && !st.includes("bridgeManualUrl") && !st.includes("bridgeUrl"), "saveBridgeState 改动了手动字段")
  assert.ok(hf.includes("if (this.bridgeManual !== '' || this.bridgeFailures < 2") && hf.includes("if (this.bridgeManual === '' && this.bridge !== 'https://' + next + ':' + BRIDGE_PORT)"), "onBridgeFailure 手动守卫缺失")
  assert.ok(!sec.includes("const PRIVATE_IP") && sec.includes("const OCTET: RegExp = /^(0|[1-9]\\d{0,2})$/;") && sec.includes("OCTET.test(s)"), "未用规范八位组正则拒绝前导零")
})
test("追加A: 固定地址只严格看 https+RFC1918+17891，允许 /voice/... path/query，拒绝错端口/伪装", () => {
  assert.ok(kd.includes('u.scheme == "https" && u.port == BRIDGE_PORT && isRfc1918(u.host) && Regex("(?i)^https://[^/?#@]+:17891($|[/?#])")'), "Android 固定地址规则未只校验 scheme/host/port")
  assert.ok(!kd.includes("u.path.isNullOrEmpty()") && !va.includes("u.path.isNullOrEmpty()"), "Android 仍要求空 path")
  assert.ok(va.includes("private fun isPinnedBridgeUrl(url: String): Boolean = BridgeDiscovery.isPinnedLanUrl(url)") && va.includes("if (isPinnedBridgeUrl(url)) conn.sslSocketFactory = bridgeSslFactory") && va.includes("val ip = pinnedIp(conn.url.toString()) ?: return"), "VoiceActivity 未按完整 URL 挂 CA/pin")
  assert.ok(sec.includes("^https:\\/\\/([^/?#@:\\s]+):17891($|[/?#])"), "鸿蒙固定地址未匹配 host+精确端口并允许 /path")
  assert.ok(!sec.includes("17891$") && !sec.includes("BRIDGE_CANDIDATES.some(v => url.indexOf(v) === 0)"), "鸿蒙仍有以 17891 结尾或前缀宽松匹配")
  assert.ok(disc.includes("^https:\\/\\/([^/?#@:\\s]+):17891($|[/?#])"), "bridgeIpOf 未同步严格解析完整 URL")
})
test("追加B: 鸿蒙迁移用 hasSync 区分全新安装与旧版已有 bridgeUrl，四现场分支存在", () => {
  const load = slice(index, "private loadConfig", 2600)
  assert.ok(load.includes("p.hasSync('bridgeManualUrl')") && load.includes("p.hasSync('bridgeUrl')"), "未用 hasSync 判断旧版是否保存过地址")
  assert.ok(/p\.hasSync\('bridgeUrl'\)\) \{[\s\S]{0,260}p\.putSync\('bridgeManualUrl', mu\)/.test(load) && /else \{[\s\S]{0,160}this\.bridgeManual = '';[\s\S]{0,200}lastVerifiedIp[\s\S]{0,240}isPrivateLanIp\(saved\)/.test(load), "旧版迁移/全新安装分支缺失")
})
test("终审5 通知：spawn 注册 error 监听，只在 spawn 成功后保存已提示 key", () => {
  const spawnIdx = notice.indexOf("child = spawn("), recordIdx = notice.indexOf('child.once("spawn"')
  assert.ok(spawnIdx > 0 && recordIdx > spawnIdx && /child\.on\("error"/.test(notice) && notice.includes("recordKey") && !notice.slice(spawnIdx, recordIdx).includes("saveNotified("), "spawn/error/recordKey 缺失或顺序异常")
})
