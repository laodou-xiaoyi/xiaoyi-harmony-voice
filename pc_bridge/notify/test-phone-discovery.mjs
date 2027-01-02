import test from "node:test"
import assert from "node:assert/strict"
import { PROTOCOL, SERVICE, BRIDGE_PORT, SPKI_PIN, parseResponse, orderedCandidates, isXiaoyiHealth, createController } from "./phone_discovery.mjs"

const rid = "AbCdEfGh12345678_iJkLmN"
const reply = (ips, overrides = {}) => Buffer.from(JSON.stringify({ protocol: PROTOCOL, version: 1, type: "response", service: SERVICE, requestId: rid, bridgePort: BRIDGE_PORT, addresses: ips, ...overrides }), "utf8")
const healthy = { ok: true, standalone: true, version: "0.6.1", profiles: 7, metrics: { requests: 1 } }
const verifier = (validIps, health = healthy) => (ip, tls) => {
  if (!validIps.includes(ip)) return { ok: false, reason: "spki_or_ca" }
  if (tls && tls.requireSan && !tls.requireSan.includes(ip)) return { ok: false, reason: "san" }
  if (tls && tls.pin && tls.pin !== SPKI_PIN) return { ok: false, reason: "pin" }
  return { ok: isXiaoyiHealth(health), reason: "health" }
}

test("gate3-1: healthy current address never broadcasts", () => {
  let calls = 0
  const c = createController({ discover: () => { calls++; return [reply(["192.168.1.82"])] }, verify: verifier(["192.168.1.82"]) })
  c.setManual("192.168.1.45")
  assert.equal(c.onHealthResult(true, rid).discovered.length, 0)
  assert.equal(calls, 0)
  assert.equal(c.onHealthResult(true, rid).switched, false)
  assert.equal(calls, 0)
})

test("gate3-2/3: forged UDP, wrong CA/SPKI/SAN, non-xiaoyi health rejected; only verified candidate saved", () => {
  const forged = [
    Buffer.from("not-json"),
    reply(["192.168.1.82"], { protocol: "other" }),
    reply(["192.168.1.82"], { requestId: "WrongRequestId12345" }),
    reply(["192.168.1.82"], { extra: "token" }),
    reply(["192.168.1.82"], { bridgePort: 0 }),
  ]
  for (const p of forged) assert.equal(parseResponse(p, rid).ok, false)
  assert.equal(parseResponse(reply(["192.168.1.82", "8.8.8.8"]), rid).addresses.join(","), "192.168.1.82")

  const c = createController({
    discover: () => [...forged, reply(["192.168.1.82", "192.168.31.64"])],
    verify: (ip, tls) => ip === "192.168.31.64" && tls.pin === SPKI_PIN && tls.requireSan.includes(ip) ? { ok: isXiaoyiHealth(tls.health) } : { ok: false },
    knownIps: [],
    tls: { pin: SPKI_PIN, requireSan: ["127.0.0.1", "192.168.31.64"], health: healthy },
  })
  c.setManual("192.168.1.45")
  c.onHealthResult(false, rid)
  const r = c.onHealthResult(false, rid)
  assert.equal(r.discovered.join(","), "192.168.1.82,192.168.31.64")
  assert.equal(r.verified.join(","), "192.168.31.64")
  assert.ok(r.switched && r.manualOverride === "192.168.31.64" && c.state().savedIp === "192.168.31.64", "手动地址验证失败且新候选完整验证通过后才替换")
  assert.equal(isXiaoyiHealth({ ...healthy, standalone: false }), false)
  assert.equal(isXiaoyiHealth({ ok: true, standalone: true, version: "1", profiles: 6, metrics: {} }), false)
})

test("gate3-4/5/6: auto switch changes only next request, manual survives, persisted last-verified survives restart", () => {
  const storeData = { manualIp: "", savedIp: "192.168.1.45", lastVerifiedIp: "192.168.1.45" }
  const store = { read: () => ({ ...storeData }), write: (v) => Object.assign(storeData, v) }
  const discover = () => [reply(["192.168.1.82"])]
  const verify = verifier(["192.168.1.82"])
  const c = createController({ store, discover, verify, knownIps: ["192.168.31.64"] })
  const inFlight = c.sendRequest("q-1234-1"); assert.equal(inFlight.address, "192.168.1.45")
  assert.equal(c.onHealthResult(false, rid).switched, false, "一次失败不触发发现"); assert.equal(c.onHealthResult(false, rid).switched, true)
  const next = c.sendRequest("q-1234-2"); assert.equal(next.address, "192.168.1.82")
  assert.equal(inFlight.requestId, "q-1234-1", "在途 requestId 未变化"); assert.equal(inFlight.resent, false)
  // 切换中应用退出，重新打开读取最后验证成功的地址。
  const restarted = createController({ store, discover, verify })
  assert.equal(restarted.state().lastVerifiedIp, "192.168.1.82")
  assert.equal(restarted.sendRequest("q-1234-3").address, "192.168.1.82")
  // 手动地址验证失败但没有任何候选通过完整校验：保持手动地址不变
  const noAlt = createController({ store, discover: () => [], verify: () => ({ ok: false }) }); noAlt.setManual("192.168.1.45")
  noAlt.onHealthResult(false, rid); noAlt.onHealthResult(false, rid)
  assert.ok(noAlt.state().manualIp === "192.168.1.45" && noAlt.sendRequest("q-1234-4").address === "192.168.1.45")
  // 手动地址失败且发现候选通过完整校验：允许替换并同步 manualIp，重启不回跳
  const c6 = createController({ store, discover: () => [reply(["192.168.1.82"])], verify: verifier(["192.168.1.82"]) })
  c6.setManual("192.168.1.45"); c6.onHealthResult(false, rid); const r6 = c6.onHealthResult(false, rid)
  assert.equal(r6.switched, true); assert.equal(r6.manualOverride, "192.168.1.82"); assert.equal(c6.state().manualIp, "192.168.1.82")
  assert.equal(createController({ store }).sendRequest("q-1234-5").address, "192.168.1.82")
  assert.deepEqual(orderedCandidates("192.168.1.45", "192.168.1.82", ["192.168.31.64"], ["192.168.1.82", "10.0.0.9"]), ["192.168.1.45", "192.168.1.82", "192.168.31.64", "10.0.0.9"])
})
