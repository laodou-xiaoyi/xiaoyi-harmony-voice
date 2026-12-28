# WorkBuddy 接管清单（宣传片）

日期：2026-12-27
核心记忆点：**给你的AI装上眼睛、耳朵和嘴巴**

## 本次事实纠正记录（2026-12-27）

- **图片/文件传输改口径**：给 AI 发送照片、图片、文件统一改为“WiFi / WiFi 网络 / 局域网发送”，删除图片/文件经 USB 传输、USB 直连发送等错误说法；USB 仅保留用于 USB 音响/手机当电脑麦克风和扬声器/音频链路，场景 9 的“一根 USB 线、不走 WiFi”保留。不再使用“整个应用都不走 WiFi”的概括。
- **品牌统一**：视频页眉、片尾 CTA、封面、平台文案、话题标签、主页、README 中的原品牌名统一改为“AI助手”；平台品牌话题改为 `#AI助手`；作者署名“逸穹工作室（Elyrium）｜作者：老豆、小逸”保留；GitHub 技术仓库路径 `laodou-xiaoyi/xiaoyi-harmony-voice` 保留。
- **已修改文件**：`promo/output/workbuddy_script.json`、`docs/promo/workbuddy_script.json`、`promo/generate_script.mjs`、`promo/build_video.py`、`docs/promo/timeline.json`、`docs/promo/publish/*`、`docs/index.html`、`README.md`、`docs/promo/WorkBuddy_接管清单.md`。
- **成片与封面状态**：重新渲染已完成。主助手代为执行 `python prepare_audio.py` 和 `python build_video.py`，已成功完成重新配音和渲染：
  - `promo/output/xiaoyi-voice-promo-v2.mp4` 已重新生成，时长 84.1 秒，1080x1920，24fps，H.264 + AAC；
  - 新 `promo/output/cover_vertical.png`、`cover_16x9.png` 已重新生成；
  - 已把新 mp4、两张封面、`timeline.json`、`workbuddy_script.json` 覆盖复制到 `docs/promo/`。
- **主助手验收结果**：
  - `小逸鸿蒙双模式` 在宣传文件中无命中；
  - 图片/文件经 USB 的错误表述已无命中；
  - 镜头 4/5 实际画面和字幕均已显示 WiFi；
  - 镜头 9 的 USB 音响仍保留 USB/不走 WiFi；
  - 视频与音频流可识别。

## 已完成渠道与文件

- 审核 `docs/promo` 现有 84 秒成片、10 个镜头时间线与各平台文案，确认核心叙事、镜头顺序和已真机验证的能力边界一致。
- 五个平台文案已更新核心记忆点与能力边界：`douyin.txt`、`xiaohongshu.txt`、`bilibili.txt`、`weibo.txt`、`youtube_shorts.txt`。
- 新增微信视频号文案：`wechat_channels.txt`（标题、正文、项目主页、开源地址、7 个话题）。
- 更新发布索引 `publish/README.md`（新增微信视频号行，修正各平台话题数量，补充发布状态与边界说明）和 `publish/github_announcement.md`。
- 同步更新 `timeline.json`、`workbuddy_script.json` 内的平台文案字段（未改动 10 个镜头、旁白、时长和封面 tagline，保持与现有成片/封面一致）。
- 更新 `docs/index.html` 宣传片相关文案与链接、`README.md` 宣传短片段落，以及 `promo/generate_script.mjs` 的生成提示词。
- 统一保留能力边界：豆包拍照图片通道已真机验证；WorkBuddy 桌面端图片/文件已端到端实测；ChatGPT/Codex 桌面端已接通图片/文件附件；DSH 插件保留图片/文件能力；DeepSeek 独立通道目前仅支持文字。

## 发布状态（2026-12-27 核实）

### 已发布 / 已投稿

- 抖音（`douyin.txt`，封面 `cover_vertical.png`）：已发布成功，作品已在抖音内容管理列表中核验；标题已更新为《给你的AI装上眼睛、耳朵和嘴巴》，并已置顶。
- 小红书（`xiaohongshu.txt`，封面 `cover_vertical.png`）：已发布成功，已上传 84 秒视频、标题、正文、话题和自定义封面。
- B站（`bilibili.txt`，封面 `cover_16x9.png`）：已投稿成功，页面显示“恭喜你上传第一个稿件，成为UP主”，已填写标题、简介、8 个标签、AI 内容声明、4:3/16:9 双封面。

### 尚未发布（需人工处理）

- 微博（`weibo.txt`，建议封面 `cover_16x9.png`）：尚未发布，卡在微博安全验证/验证码，需要人工完成。
- 微信视频号（`wechat_channels.txt`，建议封面 `cover_vertical.png`）：尚未发布，扫码后提示“没有可登录的视频号，创建或被授权运营视频号后可使用视频号助手”，需要先在微信里创建视频号。
- YouTube Shorts（`youtube_shorts.txt`，建议封面 `cover_vertical.png`）：尚未发布，仍需 Google/YouTube 登录及网络可用。

## 后续文案/视频优化建议

1. 如后续再重渲染视频或重做封面，可把开场/结尾口播与封面 tagline 统一为“给你的AI装上眼睛、耳朵和嘴巴”；本次已完成重新渲染与覆盖。
2. 剩余平台（微博、微信视频号、YouTube Shorts）发布后，把公开链接补回仓库 `README.md` 或发布页说明，便于汇总反馈；已发布的抖音、小红书、B站链接也可一并回填。
3. B站、微博为横屏入口，可考虑后续裁切 16:9 横版成片；当前仍建议直接上传竖屏原片。
4. 若后续新增已验证的图片/文件通道，再同步更新各平台文案中的能力边界。

## 执行边界

- 仅修改宣传片相关文件：`README.md` 宣传短片段落、`docs/index.html` 宣传片文案/链接、`docs/promo/**`、`promo/**`。
- 未改动任何应用或桥接代码功能，未碰设备、浏览器、发布后台、凭据和配置文件。
- 未执行 `git commit` / `git push`，未运行外部网络请求。
- 已由主助手代为执行 `prepare_audio.py` 与 `build_video.py` 完成重新配音和渲染，并覆盖复制到 `docs/promo/`。
