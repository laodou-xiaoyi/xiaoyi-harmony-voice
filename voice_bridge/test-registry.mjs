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
assert.equal(matchWindow(registry, { exe: "Weixin.exe", title: "任意联系人", className: "Qt51514QWindowIcon" }).id, "wechat")
assert.equal(matchWindow(registry, { exe: "chrome.exe", title: "Kimi - 会推理解析，能深度思考的AI助手", className: "Chrome_WidgetWin_1" }).id, "web-kimi")
assert.equal(matchWindow(registry, { exe: "msedge.exe", title: "DeepSeek - 对话", className: "Chrome_WidgetWin_1" }).id, "web-deepseek")

// 负例：标题撞名但 exe 不是浏览器 → 不匹配
assert.equal(matchWindow(registry, { exe: "WINWORD.EXE", title: "Kimi 报告", className: "OpusApp" }), null)
// 未注册窗口
assert.equal(matchWindow(registry, { exe: "notepad.exe", title: "无标题 - 记事本", className: "Notepad" }), null)
// 微信 titleAny 靠 exe+窗口类约束
assert.equal(matchWindow(registry, { exe: "Other.exe", title: "随便", className: "Qt51514QWindowIcon" }), null)
assert.equal(matchWindow(registry, { exe: "Weixin.exe", title: "随便", className: "OtherClass" }), null)
assert.equal(resolveWindowProfile(registry, "", { exe: "ChatGPT.exe", title: "ChatGPT", className: "Chrome_WidgetWin_1" }).id, "chatgpt-desktop")
assert.equal(resolveWindowProfile(registry, "doubao", { exe: "ChatGPT.exe", title: "ChatGPT", className: "Chrome_WidgetWin_1" }).id, "doubao", "已有的直接识别结果优先")

// 老 APK 兼容映射
const dsh = registry.byId.get("dsh")
const doubao = registry.byId.get("doubao")
const qoder = registry.byId.get("qoder")
const yuanbao = registry.byId.get("yuanbao")
const wechat = registry.byId.get("wechat")
assert.equal(phoneSubmitReason(dsh), "chat_window_dsh")
assert.equal(phoneSubmitReason(doubao), "chat_window_doubao")
// Qoder：老 APK（f490）不认识 chat_window_qoder，映射成通用 DSH 信号 → 手机轮询 /voice/reply、显示中性 "AI："
assert.equal(phoneSubmitReason(qoder), "chat_window_dsh")
assert.equal(phoneSubmitReason(yuanbao), "chat_window_dsh") // 老 APK 的通用通道：中性 "AI：" 标签 + /voice/reply
assert.equal(phoneSubmitReason(wechat), "not_chat_window")   // 只写不发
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
assert.equal(registry.byId.get("web-kimi").attachments.image, false)
assert.equal(registry.byId.get("web-kimi").attachments.file, false)
assert.equal(registry.byId.get("web-kimi").send, false)
assert.equal(registry.byId.get("web-kimi").requireChatFocus, true)
assert.equal(wechat.attachments.image, false)
assert.equal(wechat.send, false)
assert.equal(wechat.reply, null)

console.log("REGISTRY_TESTS_PASS", { profiles: registry.profiles.length })
