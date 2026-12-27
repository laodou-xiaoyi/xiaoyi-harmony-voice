import fs from "node:fs/promises"
import { askCodebuddy } from "../voice_bridge/codebuddy_backend.js"

const brief = `
你是短视频编导兼科技产品文案。请为开源项目“小逸鸿蒙双模式（AI 语音助手 + USB 音响）”做一支 45 秒左右的竖屏宣传短片。

产品事实（只能使用这些真实卖点，不要编造）：
- 逸穹工作室（Elyrium），作者老豆、小逸。
- 一套安卓/鸿蒙应用，只保留两个核心功能：AI 语音助手、USB 音响。
- 顶部“AI 语音助手 / USB 音响”两个按钮切换。
- AI 语音助手：手机本地语音识别和系统朗读，电脑端独立语音桥转发给 WorkBuddy、DSH/DeepSeek、豆包、ChatGPT/Codex 桌面端、Qoder 等，再把回复传回手机朗读。
- 手机也可以当电脑听写输入，把语音转出的文字写进 Word、WPS、记事本、表格单元格等可编辑框。
- USB 音响：手机通过 USB 线当虚拟麦克风和扬声器，电脑端用 VB-CABLE 和 WASAPI 回环；安卓用 ADB、鸿蒙用 HDC 反向端口，不走 WiFi。
- 开源地址：https://github.com/laodou-xiaoyi/xiaoyi-harmony-voice
- 当前是测试版；WorkBuddy、DeepSeek、豆包已真机验证；ChatGPT/Codex 桌面端为文字通道；图片发送目前由豆包通道支持。

请输出严格 JSON（不要 Markdown 代码块），字段如下：
{
  "title": "短片标题",
  "tagline": "一句最有传播力的话",
  "scenes": [
    {"start": 0, "duration": 5, "on_screen": "屏幕大字，最多14个汉字", "voiceover": "口语化旁白，20-35字", "visual": "画面建议"}
  ],
  "platforms": {
    "douyin": {"title": "标题", "caption": "文案", "hashtags": ["#..."]},
    "xiaohongshu": {"title": "标题", "caption": "文案", "hashtags": ["#..."]},
    "bilibili": {"title": "标题", "caption": "文案", "hashtags": ["#..."]},
    "weibo": {"title": "标题", "caption": "文案", "hashtags": ["#..."]},
    "youtube_shorts": {"title": "标题", "caption": "文案", "hashtags": ["#..."]}
  }
}
总时长控制在 42-50 秒，正好 7-8 个镜头。语气自信、直接、有科技感但不要夸张。
`

const result = await askCodebuddy(brief, {
  model: "deepseek-v4.1-flash",
  effort: "minimal",
  cwd: "D:/小逸手机音响",
  systemPrompt: "你是专业中文短视频编导。严格按要求输出可解析 JSON，不要输出解释或 Markdown 代码块。",
  timeoutMs: 90000,
})

await fs.writeFile("D:/小逸手机音响/promo/output/workbuddy_script_raw.txt", result.reply, "utf8")
let cleaned = result.reply.trim()
cleaned = cleaned.replace(/^\u0060\u0060\u0060(?:json)?\s*/i, "").replace(/\s*\u0060\u0060\u0060$/, "")
const start = cleaned.indexOf("{")
const end = cleaned.lastIndexOf("}")
if (start >= 0 && end > start) cleaned = cleaned.slice(start, end + 1)
const data = JSON.parse(cleaned)
await fs.writeFile("D:/小逸手机音响/promo/output/workbuddy_script.json", JSON.stringify(data, null, 2), "utf8")
console.log(JSON.stringify({ model: result.model, ms: result.durationMs, title: data.title, scenes: data.scenes?.length }, null, 2))
