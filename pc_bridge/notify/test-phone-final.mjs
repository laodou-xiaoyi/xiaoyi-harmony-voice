// 门3终审真实入口断言（源级，不替代手机实现）：手动优先、重启恢复、API24 Base64、前导零 IP、通知 spawn。
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const read = (rel) => fs.readFileSync(path.join(repo, rel), "utf8")
const va = read("android/app/src/main/java/com/k2fsa/sherpa/onnx/VoiceActivity.kt"), kd = read("android/app/src/main/java/com/k2fsa/sherpa/onnx/bridge/BridgeDiscovery.kt")
const index = read("app/entry/src/main/ets/pages/Index.ets"), sec = read("app/entry/src/main/ets/common/BridgeSecurity.ets"), notice = read("pc_bridge/notify/notice.mjs")
const slice = (s, from, n) => s.slice(s.indexOf(from), s.indexOf(from) + n)
test("终审1/2 Android：bridge.txt 任何合法地址都手动且失败不发现；无 bridge.txt 恢复最后验证 .82", () => {
  const load = slice(va, "private fun loadBridgeConfig", 2400), fail = slice(va, "private fun onBridgeFailure", 1600)
  assert.ok(/bridgeBase = candidate[\s\S]{0,160}bridgeManualUrl = candidate/.test(load), "bridge.txt 地址未一律标手动")
  assert.ok(!va.includes("if (!isPinnedBridgeUrl(candidate)) bridgeManualUrl"), "仍只对非 pinned 地址标手动")
  assert.ok(load.includes("xiaoyi-bridge-state.json") && load.includes("startupAutoUrl(st)"), "未从自动状态恢复")
  assert.ok(/val manual = bridgeManualUrl[\s\S]{0,260}if \(manual != null \|\|/.test(fail), "onBridgeFailure 手动未直接返回")
  assert.ok(fail.includes("if (!res.switched || bridgeManualUrl != null"), "自动切换未二次守卫手动")
  assert.ok(va.includes("if (!activityExiting && bridgeManualUrl == null)"), "健康探测不得写手动地址的自动状态")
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
  assert.ok(index.includes("p.getSync('bridgeManualUrl', '__none__')"), "loadConfig 未读独立手动字段")
  assert.ok(/if \(mu === '__none__'\) \{ mu = u \|\| ''; p\.putSync\('bridgeManualUrl', mu\)/.test(index), "旧版迁移未把 bridgeUrl 当手动")
  assert.ok(index.includes("if (mu && this.isAllowedBridgeUrl(mu)) { this.bridgeManual = mu; this.bridge = mu; }"), "手动地址未优先")
  const st = slice(index, "private saveBridgeState", 500)
  assert.ok(st.includes("p.putSync('lastVerifiedIp', ip)") && !st.includes("bridgeManualUrl") && !st.includes("bridgeUrl"), "saveBridgeState 改动了手动字段")
  const hf = slice(index, "private async onBridgeFailure", 2200)
  assert.ok(hf.includes("if (this.bridgeManual !== '' || this.bridgeFailures < 2"), "onBridgeFailure 手动未直接返回")
  assert.ok(hf.includes("if (this.bridgeManual === '' && this.bridge !== 'https://' + next + ':' + BRIDGE_PORT)"), "自动切换未守卫手动")
  assert.ok(sec.includes("const OCTET: RegExp = /^(0|[1-9]\\d{0,2})$/;") && sec.includes("OCTET.test(s)"), "未用规范八位组正则拒绝前导零")
  assert.ok(!sec.includes("const PRIVATE_IP"), "旧宽松正则仍残留")
})
test("终审5 通知：spawn 注册 error 监听，只在 spawn 成功后保存已提示 key", () => {
  const spawnIdx = notice.indexOf("child = spawn("), recordIdx = notice.indexOf('child.once("spawn"')
  assert.ok(spawnIdx > 0 && recordIdx > spawnIdx && /child\.on\("error"/.test(notice) && notice.includes("recordKey"), "spawn/error/recordKey 缺失或顺序异常")
  assert.ok(!notice.slice(spawnIdx, recordIdx).includes("saveNotified("), "spawn 后立即保存已提示")
})
