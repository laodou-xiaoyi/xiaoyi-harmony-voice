import assert from "node:assert/strict"
import { extractChatGptDesktopReply, isChatGptDesktopGenerating } from "./chatgpt_desktop_extract.js"

const T = (rid, name, x, y, w, h, parentName = "对话") => ({ type: "ControlType.Text", name, x, y, w, h, rid, parentRid: "root", parentName, off: false, offscreen: false })
const B = (name, x, y, w, h) => ({ name, x, y, w, h, rid: "b-" + name })
const base = {
  ok: true, hwnd: 1, pid: 1,
  text: [
    "你说：", "现在调试好了吗", "7:51", "复制消息", "用时 9秒",
    "ChatGPT 说：", "我先查一下", "已运行", "2", " 条命令",
    "ChatGPT 说：", "第一段回答", "工具后第二段",
    "复制", "更多操作", "7:52", "添加文件等内容", "右侧预览内容"
  ].join("\n"),
  focused: { enabled: true, hasKeyboardFocus: true, offscreen: false, processId: 1, controlType: "ControlType.Edit", className: "ProseMirror ProseMirror-focused", name: "使用 ChatGPT 工作", x: 584, y: 932, w: 713, h: 40 },
  edits: [{ type: "ControlType.Edit", name: "使用 ChatGPT 工作", cls: "ProseMirror ProseMirror-focused", x: 584, y: 932, w: 713, h: 40 }],
  elements: [
    T("u-marker", "你说：", 1307, 278, 2, 1),
    T("q", "现在调试好了吗", 1180, 290, 113, 21),
    T("a-marker-1", "ChatGPT 说：", 572, 410, 2, 1),
    T("a-1", "第一段回答", 572, 412, 615, 21),
    T("time-1", "7:51", 630, 538, 27, 20, ""),
    B("用时 9秒", 568, 370, 88, 24),
    B("执行了 2 条命令", 572, 454, 156, 24),
    T("status-1", "执行了 ", 596, 455, 53, 21),
    T("status-2", " 条命令", 657, 455, 53, 21),
    T("a-marker-2", "ChatGPT 说：", 572, 500, 2, 1),
    T("a-2", "工具后第二段", 572, 502, 684, 47),
    B("复制", 568, 580, 27, 26),
    { type: "ControlType.Edit", name: "使用 ChatGPT 工作", x: 584, y: 932, w: 713, h: 40, rid: "composer" }
  ],
  buttonRects: [B("复制", 568, 580, 27, 26), B("用时 9秒", 568, 370, 88, 24), B("执行了 2 条命令", 572, 454, 156, 24)]
}

// 1) 过滤时间戳、用时和工具状态，只返回 ChatGPT 说出的正文
{
  const r = extractChatGptDesktopReply(base, null, "现在调试好了吗")
  assert.equal(r.ok, true)
  assert.equal(r.text, "第一段回答\n工具后第二段")
  assert.ok(!r.text.includes("7:51"))
  assert.ok(!r.text.includes("执行了"))
  assert.ok(!r.text.includes("我先查一下"))
  assert.ok(!r.text.includes("右侧预览"))
}

// 2) 出现“停止”或正在执行状态时绝不判定完成，但生成中的累计文字可作为流式进度
{
  const busy = { ...base, buttonRects: [...base.buttonRects, B("停止", 1272, 980, 29, 28)] , elements: [...base.elements, { type: "ControlType.Button", name: "停止", x: 1272, y: 980, w: 29, h: 28, rid: "stop", off: false, offscreen: false }] }
  assert.equal(isChatGptDesktopGenerating(busy), true)
  const busyCommand = { ...base, buttonRects: [...base.buttonRects, B("正在执行 2 条命令", 287, 862, 172, 24)], elements: [...base.elements, { type: "ControlType.Button", name: "正在执行 2 条命令", x: 287, y: 862, w: 172, h: 24, rid: "busy-cmd", off: false, offscreen: false }] }
  assert.equal(isChatGptDesktopGenerating(busyCommand), true, "正在执行 N 条命令也必须判忙")
  const r = extractChatGptDesktopReply(busy, null, "现在调试好了吗")
  assert.equal(r.ok, true); assert.equal(r.generating, true)
  assert.equal(r.text, "我先查一下\n第一段回答\n工具后第二段")
  const waitingOnly = { ...base, text: ["你说：", "现在调试好了吗", "ChatGPT 说：", "正在思考", "停止"].join("\n"), buttonRects: [B("停止", 1272, 980, 29, 28)] }
  const empty = extractChatGptDesktopReply(waitingOnly, null, "现在调试好了吗")
  assert.equal(empty.ok, false); assert.equal(empty.generating, true)
}

// 2b) 窗口位于副屏或横向平移时，回复仍能提取（不能依赖写死的屏幕横坐标）
{
  const dx = 1920
  const shifted = {
    ...base,
    focused: { ...base.focused, x: base.focused.x + dx },
    edits: base.edits.map(e => ({ ...e, x: e.x + dx })),
    elements: base.elements.map(e => ({ ...e, x: e.x + dx })),
    buttonRects: base.buttonRects.map(e => ({ ...e, x: e.x + dx }))
  }
  const r = extractChatGptDesktopReply(shifted, null, "现在调试好了吗")
  assert.equal(r.ok, true)
  assert.equal(r.text, "第一段回答\n工具后第二段")
}

// 3) 后续用户消息和其时间戳不能混入当前回答
{
  const withNextTurn = {
    ...base,
    text: [...base.text.split("\n").slice(0, -2), "你说：", "下一句", "7:53", "ChatGPT 说：", "下一轮回答"].join("\n"),
    elements: [...base.elements, T("u-marker-2", "你说：", 1307, 594, 2, 1), T("q2", "下一句", 1180, 606, 100, 21), T("time-2", "7:52", 1244, 646, 27, 20, ""), T("a-marker-3", "ChatGPT 说：", 572, 686, 2, 1), T("a-3", "下一轮回答", 572, 688, 600, 21)]
  }
  const r = extractChatGptDesktopReply(withNextTurn, null, "现在调试好了吗")
  assert.equal(r.ok, true)
  assert.equal(r.text, "第一段回答\n工具后第二段")
}

// 4) 图片消息没有文本锚点：按基线找出本轮新出现的 ChatGPT 标记并提取回复
{
  const oldMarker = T("a-marker-old", "ChatGPT 说：", 572, 100, 2, 1)
  const oldText = T("a-old", "旧回答", 572, 102, 600, 21)
  const baseline = { ...base, elements: [oldMarker, oldText] }
  const imageReply = {
    ...base,
    elements: [
      oldMarker, oldText,
      T("u-image", "你说：", 1307, 300, 2, 1),
      T("a-marker-new", "ChatGPT 说：", 572, 700, 2, 1),
      T("a-new", "照片里是一张宣传卡片", 572, 702, 600, 21),
      { type: "ControlType.Edit", name: "使用 ChatGPT 工作", x: 584, y: 932, w: 713, h: 40, rid: "composer" }
    ]
  }
  const r = extractChatGptDesktopReply(imageReply, baseline, "", "image")
  assert.equal(r.ok, true)
  assert.equal(r.text, "照片里是一张宣传卡片")
  const none = extractChatGptDesktopReply(baseline, baseline, "", "image")
  assert.equal(none.ok, false)
}

// 5) 文档文本兜底：问题节点滚出屏幕后仍能按原问题定位，并且只取最后一段正式回复
{
  const docText = [
    "你说：", "现在调试好了吗", "7:51", "复制消息", "用时 9秒",
    "ChatGPT 说：", "我先查一下", "已运行", "2", " 条命令",
    "ChatGPT 说：", "最终回答第一段", "• 第二段",
    "复制", "更多操作", "7:52", "添加文件等内容",
    "# 架构收敛报告", "右侧预览内容"
  ].join("\n")
  const docSnap = { ok: true, focused: base.focused, text: docText }
  const r = extractChatGptDesktopReply(docSnap, null, "现在调试好了吗")
  assert.equal(r.ok, true)
  assert.equal(r.source, "document")
  assert.equal(r.text, "最终回答第一段\n• 第二段")
  assert.equal(r.streamText, "我先查一下\n最终回答第一段\n• 第二段")
  assert.ok(!r.text.includes("我先查一下"))
  assert.ok(!r.text.includes("右侧预览"))
}

// 6) 元素提取不能把右侧 Markdown 预览和工具状态行混进回复
{
  const polluted = {
    ...base,
    elements: [
      ...base.elements,
      T("right-pane", "右侧预览内容", 1377, 420, 300, 21, "使用 Markdown 编写…"),
      T("run-text", "已运行", 572, 455, 49, 21),
      T("cmd-text", " 条命令", 625, 455, 53, 21)
    ],
    buttonRects: [...base.buttonRects, B("已读取4 个文件已运行 13 条命令", 568, 454, 269, 24)]
  }
  const r = extractChatGptDesktopReply(polluted, null, "现在调试好了吗")
  assert.equal(r.ok, true)
  assert.equal(r.text, "第一段回答\n工具后第二段")
  assert.ok(!r.text.includes("右侧预览"))
  assert.ok(!r.text.includes("已运行"))
}

// 7) 离屏残留的“停止”按钮不能把已完成的回复永久判成忙碌
{
  const offscreenStop = {
    ...base,
    buttonRects: [...base.buttonRects, { ...B("停止", 0, 0, 1, 1), off: true, offscreen: true }],
    elements: [...base.elements, { type: "ControlType.Button", name: "停止", x: 0, y: 0, w: 1, h: 1, rid: "off-stop", off: true, offscreen: true }]
  }
  assert.equal(isChatGptDesktopGenerating(offscreenStop), false)
}

// 8) 带注释引用块的用户消息仍能匹配，回复尾部的“注释 N”不进入手机文本
{
  const annotated = {
    ...base,
    text: [
      "你说：",
      "\uFFFC",
      "1 条注释",
      "USB 音响：电脑重启后手机不在线，开机启动时跳过了音频桥。USB 音响：电脑重启后手…",
      "小逸，这句话是什么意思？你给我解释一下。",
      "11:58", "复制消息",
      "ChatGPT 说：",
      "第一段回答。",
      "第二段回答。注释 1",
      "复制", "更多操作", "11:58",
      "你说：", "你看看手机"
    ].join("\n")
  }
  const r = extractChatGptDesktopReply(annotated, null, "小逸，这句话是什么意思？你给我解释一下。")
  assert.equal(r.ok, true)
  assert.equal(r.text, "第一段回答。\n第二段回答。")
}

console.log("CHATGPT_DESKTOP_EXTRACT_TESTS_PASS")
