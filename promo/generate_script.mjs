import fs from "node:fs/promises"
import { askCodebuddy } from "../voice_bridge/codebuddy_backend.js"

const brief = `
你是短视频编导兼科技产品文案。请为开源项目“AI助手（AI 语音助手 + USB 音响）”重做一支 65-75 秒竖屏宣传短片。

这次的核心叙事必须是：给你的AI装上眼睛、耳朵和嘴巴——手机是 AI 的眼睛、耳朵、嘴巴，也是电脑的麦克风和音箱。

产品事实（只能使用这些真实卖点，不要编造）：
- 逸穹工作室（Elyrium），作者老豆、小逸；一套安卓/鸿蒙应用，顶部“AI 语音助手 / USB 音响”两个按钮切换。
- 耳朵：手机本地语音识别你说的话，把文字送进电脑端 AI；离线识别，不依赖云端听写。
- 嘴巴：电脑端 AI 的回复传回手机，由手机系统直接朗读。
- 眼睛：在手机上“拍照给 AI”，对准目标点“拍这张”，照片通过 WiFi/局域网网络直接送进电脑端 AI。安卓真机已验证：照片直接进入豆包工作并自动提问，豆包能识别照片里的物体并回答。
- 文件：手机里的照片、文件通过 WiFi/局域网网络从“选文件发给 AI”入口发送；当前已真机验证的是豆包拍照图片通道，DSH 插件模式保留图片/文件能力。不要说所有 AI 客户端都支持图片文件。图片/文件传输一律写 WiFi/网络，不得写成有线直连。
- 电脑端一个独立语音桥，连接 WorkBuddy、DeepSeek、豆包等桌面端 AI，回复再原路带回手机。WorkBuddy、DeepSeek、豆包已真机验证；WorkBuddy 桌面端支持图片/文件并已端到端实测，ChatGPT/Codex 桌面端支持图片/文件附件；独立 DeepSeek 通道目前仅支持文字。
- 手机还能把语音直接写进 Word、WPS、记事本、表格单元格等普通可编辑框，作为电脑听写输入。
- USB 音响的最终目的不是听歌，而是：当电脑没有麦克风、没有音响时，用一部手机同时充当电脑麦克风和扬声器，让人能直接语音控制电脑桌面、和电脑端 AI 语音交互。
- 安卓走 ADB、鸿蒙走 HDC 反向端口；电脑端 VB-CABLE + WASAPI 回环；USB 音响音频链路使用一根 USB 数据线双向传输，不走 WiFi。注意：USB 仅用于 USB 音响/手机当电脑麦克风和扬声器/音频链路，不要概括成整个应用都不走 WiFi。
- 品牌统一称呼“AI助手”；作者署名为“逸穹工作室（Elyrium）｜作者：老豆、小逸”；GitHub 仓库技术路径保留 laodou-xiaoyi/xiaoyi-harmony-voice。
- 开源地址：https://github.com/laodou-xiaoyi/xiaoyi-harmony-voice

请严格按下面 10 个镜头顺序写，必须每个 slot 恰好一次：
1. horizon：开场总概念，亮出“AI 的眼睛、耳朵、嘴巴”，并抛出“没有麦克风，没有音响？一部手机就够”。
2. ears：重点讲耳朵——手机本地识别。
3. mouth：重点讲嘴巴——系统朗读 AI 回复。
4. eyes：全片第一重点。讲清楚手机拍照给 AI：对准东西、点拍这张，照片通过 WiFi/局域网网络直接进电脑端 AI，AI 当场看图回答。画面和旁白都要有“拍这张”和“直接送进 AI”的强记忆点。
5. files：第二重点。讲手机里的照片、文件经 WiFi/局域网网络直接发给支持附件的 AI，不用先拷贝到电脑。注意准确说明当前已真机验证的是豆包拍照图片通道。
6. bridge：简洁说明一个独立语音桥连 WorkBuddy、DeepSeek、豆包等，回复回到手机。
7. dictation：简洁说明手机还能当电脑听写输入，写进 Word/WPS/记事本/表格。
8. usb_purpose：全片第二重点。明确回答“USB 音响最终是为了什么”：不是为了放歌，是电脑没麦克风没音响时，一部手机完成电脑桌面语音交互。
9. wired_desktop：USB 音响音频链路用一根 USB 线连接手机和电脑，安卓 ADB、鸿蒙 HDC 反向端口，不走 WiFi；对着手机说，电脑听见，电脑的声音由手机说出来。
10. cta：总结“一部手机，做 AI 的眼睛、耳朵、嘴巴，也做电脑的麦克风和音箱”，喊出开源测试版和 GitHub 搜“AI助手”（仓库 laodou-xiaoyi/xiaoyi-harmony-voice）。

平台文案要求：品牌统一写“AI助手”，品牌话题用 #AI助手，作者署名保留“逸穹工作室（Elyrium）｜作者：老豆、小逸”；拍照/图片/文件传输一律写 WiFi/网络；USB 只用于 USB 音响音频链路。

请输出严格 JSON（不要 Markdown 代码块），字段如下：
{
  "title": "短片标题",
  "tagline": "一句最有传播力的话，突出手机就是 AI 的眼睛、耳朵、嘴巴和电脑语音入口",
  "scenes": [
    {"slot": "horizon", "on_screen": "屏幕大字，最多12个汉字", "voiceover": "口语化中文旁白，25-48字", "visual": "画面建议"}
  ],
  "platforms": {
    "douyin": {"title": "标题", "caption": "文案，突出眼睛耳朵嘴巴、拍照直传AI、没麦克风音响也能语音操作电脑", "hashtags": ["#..."]},
    "xiaohongshu": {"title": "标题", "caption": "文案，突出使用场景和解决什么问题", "hashtags": ["#..."]},
    "bilibili": {"title": "标题", "caption": "完整说明，包含真实能力边界", "hashtags": ["#..."]},
    "weibo": {"title": "标题", "caption": "简短有力", "hashtags": ["#..."]},
    "wechat_channels": {"title": "标题", "caption": "微信视频号文案，突出核心记忆点和能力边界", "hashtags": ["#..."]},
    "youtube_shorts": {"title": "English title", "caption": "English caption with honest capability limits", "hashtags": ["#..."]}
  }
}
总旁白约 300-380 个汉字，总时长目标 65-75 秒。语气直接、清晰、有场景感；不要堆技术名词，技术和平台限制只在必要处点到。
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
