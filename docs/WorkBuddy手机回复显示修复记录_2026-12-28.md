# WorkBuddy 手机回复显示修复记录（2026-12-28）

## 现象

WorkBuddy 桌面端回复正常，但传回鸿蒙手机后，手机显示的是带 `**`、反引号和 `-` 的原始 Markdown，且长回复首屏显示到一半，容易误以为手机收到的是另一段内容。

## 核对结果

- 核对 WorkBuddy 本地会话 JSONL 与语音桥 `workbuddy_desktop.js`：本轮回复原文为 329 字符，语音桥取到的内容与桌面最终回复一致，没有替换成别的会话内容。
- 手机端此前直接显示了原始 Markdown，并把带 Markdown 的文本交给鸿蒙 TTS 朗读；Android 端已有朗读清理但显示仍是原文。
- 长回复所在滚动区域默认停在顶部，首屏只显示到“旁边小电阻是”，需要手动上滑才能看全。

## 修复内容

- 鸿蒙 `Index.ets`：
  - 新增 `cleanReplyForDisplay`，去掉 Markdown 标记并保留 `•` 列表和段落，手机显示与桌面正文一致；
  - 新增 `cleanForSpeech`，朗读前清掉 Markdown、反引号、链接和多余标点，并处理数字、`≈`、`kΩ` 等单位；
  - 连续模式回声检测改用实际朗读的纯文本，避免把手机自己的朗读误当用户输入；
  - 长回复上方增加“在回复卡片内上下滑动可看全文”提示。
- 安卓 `VoiceActivity.kt`：同步新增 `cleanReplyForDisplay` 并用于回复显示；朗读继续使用 `cleanForSpeech`。
- 语音桥 `workbuddy_desktop.js`：
  - 忽略 `<cb_summary>` 上下文摘要和 `system-reminder` 中的历史附件标记；
  - 附件匹配只认真正的新用户附件消息，并增加本次监听时间下限，避免新文件/旧历史误命中。
- 语音桥 `reply_format.js`：新增统一回复显示清洗并在 `jobView` / `dictationReplyView` / DSH 旧回退通道复用，自动测试覆盖实际 329 字回复样例。
- `workbuddy_desktop.js`：多个 WorkBuddy 会话同时出现新附件消息时，按用户消息时间最接近本次监听的候选选择，避免按目录顺序误锁后台会话。

## 验证与产物

- `voice_bridge` 下 `npm.cmd test` 全部通过（含新增的摘要误命中、时间戳过滤测试）。
- 用本次 WorkBuddy 原回复做回放：语音桥返回原文 329 字符；清理后显示 303 字符，无残留 `**`、反引号和 `-` 列表符。
- 鸿蒙 HAP 终版构建成功并安装到 Mate 60：`D:\小逸手机音响\dist\xiaoyi-harmony-2.2.0.hap`，SHA-256 `2474D0D73AC44744AB022B50EF76B6D13373955DE0F7AC68C4FC5046BCCCDAAC`。
- 安卓 APK 终版构建成功：`D:\小逸手机音响\dist\xiaoyi-android-2.2.0-debug.apk`，SHA-256 `B64920FA62995FD603994206A8DD01AD4A4DA1FAFA267DED03FC70367916ED4D`（无安卓真机连接，待接机复测）。
