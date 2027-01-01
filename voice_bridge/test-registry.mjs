// 注册表匹配单元测试：识别规则全在 profiles.json 里，这里验证行为。
// Run: node test-registry.mjs
import assert from "node:assert/strict"
import { loadRegistry, matchWindow, resolveWindowProfile, phoneSubmitReason, classifyWindow } from "./registry.js"

const registry = loadRegistry({ log: () => {} })

// 已知桌面客户端（含本机实测过的窗口特征）
assert.equal(matchWindow(registry, { exe: "Qoder CN.exe", title: "Qoder CN", className: "Chrome_WidgetWin_1" }).id, "qoder")
assert.equal(matchWindow(registry, { exe: "DoubaoWork.exe", title: "筛选A火视频 - 豆包工作", className: "Chrome_WidgetWin_1" }).id, "doubao")
assert.equal(matchWindow(registry, { exe: "DeepSeek Harness.exe", title: "语音输入唤小逸 — DeepSeek Harness", className: "Chrome_WidgetWin_1" }).id, "dsh")
assert.equal(matchWindow(registry, { exe: "yuanbao.exe", title: "元宝", className: "Tauri Window" }).id, "yuanbao")
assert.equal(matchWindow(registry, { exe: "Orca.exe", title: "Orca", className: "Chrome_WidgetWin_1" }).id, "orca")
assert.equal(registry.profiles.length, 7)
assert.ok(registry.profiles.every(p => p.send === true && p.reply), "只保留可真正发送并取回复的主链目标")
assert.equal(registry.byId.has("wechat"), false)
assert.equal(registry.byId.has("web-kimi"), false)

// 负例：标题撞名但 exe 不是浏览器 → 不匹配
assert.equal(matchWindow(registry, { exe: "WINWORD.EXE", title: "Kimi 报告", className: "OpusApp" }), null)
// 未注册窗口
assert.equal(matchWindow(registry, { exe: "notepad.exe", title: "无标题 - 记事本", className: "Notepad" }), null)
// 未注册或已删除的旧别名不能误命中
assert.equal(matchWindow(registry, { exe: "Other.exe", title: "随便", className: "Qt51514QWindowIcon" }), null)
assert.equal(matchWindow(registry, { exe: "Weixin.exe", title: "随便", className: "OtherClass" }), null)
assert.equal(resolveWindowProfile(registry, "", { exe: "ChatGPT.exe", title: "ChatGPT", className: "Chrome_WidgetWin_1" }).id, "chatgpt-desktop")
assert.equal(resolveWindowProfile(registry, "doubao", { exe: "ChatGPT.exe", title: "ChatGPT", className: "Chrome_WidgetWin_1" }).id, "doubao", "已有的直接识别结果优先")

// 老 APK 兼容映射
const dsh = registry.byId.get("dsh")
const doubao = registry.byId.get("doubao")
const qoder = registry.byId.get("qoder")
const yuanbao = registry.byId.get("yuanbao")
assert.equal(phoneSubmitReason(dsh), "chat_window_dsh")
assert.equal(phoneSubmitReason(doubao), "chat_window_doubao")
// Qoder：老 APK 不认识 chat_window_qoder，映射成通用 DSH 信号，由手机轮询 /voice/dictate/reply。
assert.equal(phoneSubmitReason(qoder), "chat_window_dsh")
assert.equal(phoneSubmitReason(yuanbao), "chat_window_dsh") // 老 APK 的通用对话轮询通道
assert.equal(phoneSubmitReason(null), "not_chat_window")

// WorkBuddy（新旧两个 exe）：桌面窗口走 SendInput，回复从本地会话 JSONL 读取。
const wb = registry.byId.get("workbuddy")
assert.ok(wb, "workbuddy profile 应存在")
assert.equal(matchWindow(registry, { exe: "WorkBuddyAI-app.exe", title: "WorkBuddy AI", className: "Chrome_WidgetWin_1" }).id, "workbuddy")
assert.equal(matchWindow(registry, { exe: "WorkBuddy-app.exe", title: "WorkBuddy", className: "Chrome_WidgetWin_1" }).id, "workbuddy")
assert.equal(wb.focusFallback, "window")
assert.equal(wb.requireChatFocus, false)
assert.equal(wb.send, true)
assert.equal(wb.channel, "uia")
assert.equal(wb.reply.strategy, "workbuddy-local")
assert.equal(wb.attachments.image, true)
assert.equal(wb.attachments.file, true)
assert.equal(phoneSubmitReason(wb), "chat_window_dsh")
assert.equal(wb.verified, true)

// Orca 桌面端：ProseMirror 输入框 + 本地会话库读取本轮最终正文。
const orca = registry.byId.get("orca")
assert.ok(orca, "orca profile 应存在")
assert.equal(orca.channel, "uia")
assert.equal(orca.verified, true)
assert.equal(orca.send, true)
assert.equal(orca.reply.strategy, "orca-local")
assert.equal(orca.focus.controlType, "ControlType.Edit")
assert.equal(orca.focus.frameworkId, "Chrome")
assert.ok(orca.focus.classNameContains.includes("ProseMirror"))
assert.equal(orca.attachments.image, false)
assert.equal(orca.attachments.file, false)
assert.equal(phoneSubmitReason(orca), "chat_window_dsh")

// ChatGPT 桌面客户端：只在真实 ProseMirror 输入框焦点下匹配
const cg = registry.byId.get("chatgpt-desktop")
assert.ok(cg, "chatgpt-desktop profile 应存在")
assert.equal(matchWindow(registry, { exe: "ChatGPT.exe", title: "ChatGPT", className: "Chrome_WidgetWin_1" }).id, "chatgpt-desktop")
assert.equal(matchWindow(registry, { exe: "ChatGPT.exe", title: "Codex", className: "Chrome_WidgetWin_1" }).id, "chatgpt-desktop")
assert.equal(cg.requireChatFocus, false)
assert.equal(cg.focus.controlType, "ControlType.Edit")
assert.equal(cg.focus.frameworkId, "Chrome")
assert.ok(cg.focus.classNameContains.includes("ProseMirror"))
assert.ok(cg.focus.nameContains.includes("ChatGPT"))
assert.ok(cg.focus.nameContains.includes("Codex"))
assert.equal(cg.send, true)
assert.equal(cg.attachments.image, true)
assert.equal(cg.attachments.file, true)

// 分类：支持 / 疑似 AI 未注册 / 其他
assert.equal(classifyWindow(registry, { exe: "yuanbao.exe", title: "元宝", className: "Tauri Window" }).kind, "supported")
assert.equal(classifyWindow(registry, { exe: "unknown.exe", title: "Gemini 对话", className: "X" }).kind, "candidate")
assert.equal(classifyWindow(registry, { exe: "notepad.exe", title: "无标题 - 记事本", className: "Notepad" }).kind, "other")

// 默认值：未实测 profile 也有完整的回复参数与能力声明
assert.equal(yuanbao.reply.strategy, "baseline-diff")
assert.ok(yuanbao.reply.stablePolls >= 1)
assert.equal(yuanbao.send, true)
assert.equal(yuanbao.verified, false)
assert.equal(dsh.attachments.image, true)
assert.equal(dsh.attachments.file, true)
// 已确认输入框的应用才开通通用附件；未实测网页版默认安全停用
assert.equal(qoder.attachments.image, true)
assert.equal(qoder.attachments.file, true)
assert.equal(qoder.attachments.flow, "generic")

console.log("REGISTRY_TESTS_PASS", { profiles: registry.profiles.length })
