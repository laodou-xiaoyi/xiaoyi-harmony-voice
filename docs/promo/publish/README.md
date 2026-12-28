# AI助手 · 宣传片发布包

**逸穹工作室（Elyrium）｜作者：老豆、小逸**

核心记忆点：**给你的AI装上眼睛、耳朵和嘴巴**。

## 公开入口

- 宣传主页：<https://laodou-xiaoyi.github.io/xiaoyi-harmony-voice/>
- 源码仓库：<https://github.com/laodou-xiaoyi/xiaoyi-harmony-voice>
- 发布页：<https://github.com/laodou-xiaoyi/xiaoyi-harmony-voice/releases/tag/v2.1.0>
- 短片直链：<https://github.com/laodou-xiaoyi/xiaoyi-harmony-voice/releases/download/v2.1.1/xiaoyi-voice-promo-v2.mp4>
- 整包素材下载：<https://github.com/laodou-xiaoyi/xiaoyi-harmony-voice/releases/download/v2.1.1/xiaoyi-promo-publish-kit-v2.zip>

## 视频与封面

- 竖屏成片：`docs/promo/xiaoyi-voice-promo-v2.mp4`（1080×1920、约 84 秒、10 个镜头、H.264 + AAC）
- 竖屏封面：`docs/promo/cover_vertical.png`（1080×1920）
- 横屏封面：`docs/promo/cover_16x9.png`（1280×720）

## 平台上传对照与当前状态

| 平台 | 标题与正文 | 建议封面 | 建议话题 | 当前状态 |
| --- | --- | --- | --- | --- |
| 抖音 | `douyin.txt` | `cover_vertical.png` | 使用文案末尾的 7 个话题 | 已发布（已核验；标题《给你的AI装上眼睛、耳朵和嘴巴》，已置顶） |
| 小红书 | `xiaohongshu.txt` | `cover_vertical.png` | 使用文案末尾的 7 个话题 | 已发布（视频、标题、正文、话题、自定义封面均已上传） |
| B站 | `bilibili.txt` | `cover_16x9.png` | 使用文案末尾的 6 个话题 | 已投稿（标题、简介、8 个标签、AI 内容声明、4:3/16:9 双封面已填） |
| 微博 | `weibo.txt` | `cover_16x9.png` | 使用文案末尾的 6 个话题 | 尚未发布：卡在微博安全验证/验证码，需人工完成 |
| 微信视频号 | `wechat_channels.txt` | `cover_vertical.png` | 使用文案末尾的 7 个话题 | 尚未发布：需先在微信里创建视频号（扫码提示无可登录视频号） |
| YouTube Shorts | `youtube_shorts.txt` | `cover_vertical.png` | 使用文案末尾的 6 个话题 | 尚未发布：需 Google/YouTube 登录及网络可用 |

## 发布要点

1. 六个平台使用同一个竖屏 MP4，不要再次压缩，保留原始清晰度。
2. 抖音、小红书、微信视频号、Shorts 选择 9:16 竖屏发布；B站和微博可直接上传原片。
3. 标题、正文和话题标签可整段复制对应 `.txt` 文件。
4. 发布后把公开链接补到仓库的 `README.md` 或发布页说明中，便于继续汇总反馈。
5. 本片核心叙事：**给你的AI装上眼睛、耳朵和嘴巴**——手机是 AI 的眼睛、耳朵、嘴巴，也是电脑没有外设时的麦克风和音箱。
6. 本发布包只描述已经验证过的功能：豆包拍照图片通道已真机验证，WorkBuddy 桌面端图片/文件已端到端实测；ChatGPT/Codex 桌面端已接通图片/文件附件；DSH 插件保留图片/文件能力；DeepSeek 独立通道目前仅支持文字。
7. 传输口径：给 AI 发送图片、文件走 WiFi/局域网网络；USB 只用于 USB 音响/手机当电脑麦克风和扬声器/音频链路（一根 USB 线、不走 WiFi）。
8. 当前抖音、小红书已发布，B站已投稿；仅剩微博（安全验证/验证码）、微信视频号（需先在微信创建视频号）、YouTube Shorts（需 Google/YouTube 登录及网络可用）需人工完成。接管记录见 `docs/promo/WorkBuddy_接管清单.md`。
