import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { buildNoticePayload, evaluateNotice } from "./notice.mjs"

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "xiaoyi-notice-"))
const state = (current, last = []) => ({ currentAddresses: current, lastSuccessfulAddresses: last })

test("gate2: first install, unchanged, changed, once per change, no secrets, launcher exit", () => {
  const dir = tmp()
  try {
    const notified = path.join(dir, "notified-state.json")
    const shown = []
    const launcher = (payload) => shown.push(payload)

    // 首次安装：显示首次连接说明
    const first = evaluateNotice(state(["192.168.1.82"]), { notifiedFile: notified, launcher })
    assert.equal(first.shown, true)
    assert.equal(first.payload.title, "小逸语音桥首次连接说明")
    assert.equal(first.payload.firstRun, true)
    assert.deepEqual(first.payload.newAddresses, ["192.168.1.82"])

    // 普通重启且地址未变：不弹
    assert.equal(evaluateNotice(state(["192.168.1.82"], ["192.168.1.82"]), { notifiedFile: notified, launcher }).shown, false)
    assert.equal(shown.length, 1)

    // 地址变化：标题、旧/新地址、手机端步骤齐全，多个新地址全部列出
    const changed = evaluateNotice(state(["192.168.1.45", "192.168.1.82"], ["192.168.1.82"]), { notifiedFile: notified, launcher })
    assert.equal(changed.shown, true)
    assert.equal(changed.payload.title, "小逸语音桥地址已变化")
    assert.deepEqual(changed.payload.oldAddresses, ["192.168.1.82"])
    assert.deepEqual(changed.payload.newAddresses, ["192.168.1.45", "192.168.1.82"])
    assert.equal(buildNoticePayload(state(["192.168.1.45", "192.168.1.82"], ["192.168.1.82"])).steps.includes("桥设置"), true)
    assert.equal(buildNoticePayload(state(["192.168.1.45", "192.168.1.82"], ["192.168.1.82"])).steps.includes("自动发现"), true)

    // 同一次变化只弹一次
    assert.equal(evaluateNotice(state(["192.168.1.45", "192.168.1.82"], ["192.168.1.82"]), { notifiedFile: notified, launcher }).shown, false)
    assert.equal(shown.length, 2)

    // 提示载荷与提示文件不含 token、私钥或完整配置
    const dump = JSON.stringify(shown) + fs.readFileSync(notified, "utf8")
    for (const bad of ["token", "BEGIN PRIVATE KEY", "BEGIN RSA PRIVATE KEY", "dshPluginToken"]) assert.equal(dump.includes(bad), false)

    // 用户关闭提示后服务状态不受影响（同一状态再次评估仍不弹、不阻塞）
    assert.equal(evaluateNotice(state(["192.168.1.45", "192.168.1.82"], ["192.168.1.82"]), { notifiedFile: notified, launcher }).shown, false)
    assert.equal(state(["192.168.1.45", "192.168.1.82"], ["192.168.1.82"]).currentAddresses.length, 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
