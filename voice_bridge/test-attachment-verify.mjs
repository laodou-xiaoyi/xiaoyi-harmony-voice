import assert from "node:assert/strict"
import { findNewImages, findNewFileCards } from "./attachment_verify.js"

const focus = { enabled: true, hasKeyboardFocus: true, offscreen: false, processId: 7, x: 100, y: 300, w: 420, h: 40 }
const base = { ok: true, pid: 7, focused: focus, images: [{ rid: "old-img", name: "old.png", x: 120, y: 200, w: 40, h: 40 }], entries: [{ rid: "old-text", name: "old.txt", x: 120, y: 260, w: 80, h: 20 }] }

// 1) 输入框附近的新图片才算粘贴成功
{
  const after = { ...base, images: [...base.images, { rid: "new-img", name: "photo.jpg", x: 130, y: 240, w: 64, h: 64 }] }
  assert.equal(findNewImages(base, after).length, 1)
}

// 2) 窗口别处（头像、广告、历史消息）的新图片不能误确认
{
  const after = { ...base, images: [...base.images, { rid: "banner", name: "banner.png", x: 900, y: 80, w: 120, h: 80 }] }
  assert.equal(findNewImages(base, after).length, 0)
}

// 3) 焦点不属于快照窗口时拒绝
{
  const after = { ...base, pid: 8, images: [...base.images, { rid: "new-img", name: "photo.jpg", x: 130, y: 240, w: 64, h: 64 }] }
  assert.equal(findNewImages(base, after).length, 0)
}

// 4) 文件名卡片必须在输入框区域；输入框外出现同名字文本不算
{
  const good = { ...base, entries: [...base.entries, { rid: "new-card", name: "报告.pdf", x: 130, y: 255, w: 100, h: 20 }], images: [] }
  const bad = { ...base, entries: [...base.entries, { rid: "new-card", name: "报告.pdf", x: 900, y: 80, w: 100, h: 20 }], images: [] }
  assert.equal(findNewFileCards(base, good, "报告.pdf").length, 1)
  assert.equal(findNewFileCards(base, bad, "报告.pdf").length, 0)
}

console.log("ATTACHMENT_VERIFY_TESTS_PASS")
