# WorkBuddy 桌面通道修复记录（2026-12-28）

## 问题

手机语音助手识别到 WorkBuddy 窗口时，文字被送到 CodeBuddy CLI 后台，WorkBuddy 桌面窗口里看不到发送内容。原因是 `profiles.json` 的 `workbuddy` 配置使用了 `channel: codebuddy-cli` 和 `reply.strategy: codebuddy-cli`。

## 修改

- `workbuddy` 改为 `channel: uia`，通过桌面窗口焦点用 SendInput 把文字敲进 WorkBuddy 桌面输入框并按回车发送。
- 新增 `workbuddy_desktop.js`：只读监听 `%USERPROFILE%\.workbuddy-ai\projects\*\*.jsonl`，用本轮 `<user_query>` 和 `conversationRequestId` 配对 WorkBuddy 桌面端保存的回复，等待 `acp-terminal-state` 结束后把最终 `output_text` 返回手机。
- `index.js` 在发送前记录会话文件基线，发送成功后启动 WorkBuddy 桌面回复监听；CLI 通道仍保留给 DeepSeek 独立模式。
- `test-workbuddy-desktop.mjs` 覆盖会话解析与新增/追加会话文件监听；`npm.cmd test` 全部通过。

## 真机/桌面验证

- 激活 WorkBuddy AI 桌面窗口并点击输入框，直接向语音桥 `/voice/dictate` 发送“只回复：WorkBuddy桌面通道已恢复”：
  - 响应：`target=workbuddy`、`submitted=true`；
  - WorkBuddy 桌面窗口显示用户消息和回复“WorkBuddy桌面通道已恢复”；
  - `/voice/reply` 在约 5.5 秒后返回 `state=done`，reason 为 `workbuddy_desktop_end_turn`，手机可正常朗读。

## 图片通道补充（同日下午）

- WorkBuddy 桌面端开通图片附件：`attachments.image=true`，使用通用剪贴板粘贴流程（`blind=true`），发送后按本轮 `image_blob_ref` 匹配 WorkBuddy 本地会话并读取最终回复。
- 通过 `/voice/image` 对 WorkBuddy 桌面端完成端到端实测：接口返回 200、`target=workbuddy`；WorkBuddy 桌面显示图片卡片与回复，语音桥约 10.2 秒取回回复并回传手机。
- ChatGPT / Codex 桌面端开通图片附件：粘贴到 ProseMirror 输入框后，UIA 能检测到新的 `ControlType.Image`（`用户附件`）节点；新增图片模式回复提取，按基线中不存在的 `ChatGPT 说：` 标记提取本轮回复。
- 手动验证 ChatGPT/Codex 桌面输入框可接收并移除图片附件；实际发送需等 ChatGPT/Codex 当前回答结束后，由手机拍照触发。

## 注入器剪贴板崩溃修复（13:38）

- 现象：手机发图时返回 `INJECTOR_DOWN`；Windows 事件日志显示 `powershell.exe` 以 `0xc0000374`（ntdll 堆损坏）退出，时间与两次发图一致。
- 原因：旧剪贴板备份逻辑对所有格式调用 `GlobalSize/GlobalLock`，遇到 GDI 位图或 OLE 私有格式时会破坏 PowerShell 堆。
- 修复：`win_injector.ps1` 只备份已知安全的 HGLOBAL 格式（文本、HTML、PNG/JPEG、DIB、HDROP、Locale 等），跳过 GDI 与未知私有格式，不再调用 `OleDuplicateData` / 对非 HGLOBAL 句柄操作。
- 复测：先把剪贴板设置为 `System.Drawing.Bitmap`（会生成 GDI 位图格式），再经 `/voice/image` 向 WorkBuddy 发图；返回 200，WorkBuddy 正常收到图片并回复，注入助手进程保持存活，Windows 日志无新增崩溃。

## 文件附件补充（14:27）

- WorkBuddy 与 ChatGPT/Codex 桌面端开启 `attachments.file=true`；WorkBuddy 文件消息实际记录为 `<user_query>@"文件路径"</user_query>`，`hasWorkbuddyAttachment` 已补充文件路径/附件引用匹配。
- 通过 `/voice/file` 向 WorkBuddy 发送 `IMG_20261228_142349.jpg`（640×360 JPEG）：返回 200、`target=workbuddy`，WorkBuddy 桌面收到文件并回复，语音桥约 32.2 秒取回回复（`workbuddy_desktop_end_turn`）。
- 手动验证 ChatGPT/Codex 桌面主输入框粘贴 `xiaoyi_test_photo.jpg`（CF_HDROP）后，UIA 出现“用户附件”图片节点和“移除‘xiaoyi_test_photo.jpg’”按钮，附件可正常移除；文件模式回复提取沿用图片模式的基线新标记逻辑。
