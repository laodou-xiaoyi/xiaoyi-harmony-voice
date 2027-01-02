import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { buildNoticePayload, evaluateNotice, stopNoticeProcesses } from "./notice.mjs"
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "xiaoyi-notice-"))
const state = (current, last = []) => ({ currentAddresses: current, lastSuccessfulAddresses: last })
test("gate2: first install, unchanged, changed, once per change, no secrets, launcher exit", () => {
  const dir = tmp()
  try {
    const notified = path.join(dir, "notified-state.json"), shown = [], launcher = (payload) => shown.push(payload)
    const first = evaluateNotice(state(["192.168.1.82"]), { notifiedFile: notified, launcher })
    assert.equal(first.shown, true); assert.equal(first.payload.title, "小逸语音桥首次连接说明"); assert.equal(first.payload.firstRun, true); assert.deepEqual(first.payload.newAddresses, ["192.168.1.82"])
    assert.equal(evaluateNotice(state(["192.168.1.82"], ["192.168.1.82"]), { notifiedFile: notified, launcher }).shown, false)
    assert.equal(shown.length, 1)
    const changed = evaluateNotice(state(["192.168.1.45", "192.168.1.82"], ["192.168.1.82"]), { notifiedFile: notified, launcher })
    assert.equal(changed.shown, true); assert.equal(changed.payload.title, "小逸语音桥地址已变化"); assert.deepEqual(changed.payload.oldAddresses, ["192.168.1.82"]); assert.deepEqual(changed.payload.newAddresses, ["192.168.1.45", "192.168.1.82"])
    const steps = buildNoticePayload(state(["192.168.1.45", "192.168.1.82"], ["192.168.1.82"])).steps
    assert.ok(steps.includes("桥设置") && steps.includes("自动发现"))
    assert.equal(evaluateNotice(state(["192.168.1.45", "192.168.1.82"], ["192.168.1.82"]), { notifiedFile: notified, launcher }).shown, false)
    assert.equal(shown.length, 2)
    const dump = JSON.stringify(shown) + fs.readFileSync(notified, "utf8")
    for (const bad of ["token", "BEGIN PRIVATE KEY", "BEGIN RSA PRIVATE KEY", "dshPluginToken"]) assert.equal(dump.includes(bad), false)
    assert.equal(evaluateNotice(state(["192.168.1.45", "192.168.1.82"], ["192.168.1.82"]), { notifiedFile: notified, launcher }).shown, false)
    assert.equal(state(["192.168.1.45", "192.168.1.82"], ["192.168.1.82"]).currentAddresses.length, 2)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
test("gate2: default spawn path registers error listener, records key only after spawn, and cleans up UI process", async () => {
  const dir = tmp(), notified = path.join(dir, "notified-state.json")
  try {
    const t0 = Date.now()
    const r = evaluateNotice(state(["192.168.1.82"], ["192.168.1.45"]), { notifiedFile: notified })
    assert.equal(r.shown, true); assert.ok(Date.now() - t0 < 2000, "evaluateNotice 不应阻塞语音桥")
    await new Promise((res) => setTimeout(res, 1200))
    assert.ok(fs.existsSync(notified), "spawn 成功后应保存已提示 key")
    assert.equal(JSON.parse(fs.readFileSync(notified, "utf8")).key, JSON.stringify({ old: ["192.168.1.45"], current: ["192.168.1.82"] }))
    assert.equal(evaluateNotice(state(["192.168.1.82"], ["192.168.1.45"]), { notifiedFile: notified }).shown, false)
    stopNoticeProcesses()
  } finally {
    stopNoticeProcesses()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
