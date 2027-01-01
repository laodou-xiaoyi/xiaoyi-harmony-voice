# 小逸语音桥 0.5.9

**逸穹工作室（Elyrium）｜作者：老豆、小逸**

本目录是可在 Windows 上独立运行的 AI 语音桥，也保留 DSH/Cordis 插件入口。

## 工作方式

- 接收手机发来的文字/语音转写；
- 识别当前前台 AI 窗口，或使用配置的 CLI 后端；
- 将文字发送给 AI，并把回复返回给手机；
- 本机正式配置监听 `0.0.0.0:17891` 的 HTTPS；也保留 `127.0.0.1` + HDC/ADB 反向端口模式。

## 后端与客户端

| 客户端 | 通道 | 状态 |
|---|---|---|
| WorkBuddy AI | `uia` 桌面窗口 SendInput + 本地会话 JSONL 读取回复（默认走当前桌面聊天/免费模型） | 已实测 |
| Orca | `uia` ProseMirror 输入框 SendInput + 本地会话 SQLite 读取本轮最终正文 | 已实测 |
| DSH / DeepSeek | DSH 插件为 `dsh-api`；独立 WiFi 桥检测到前台 DSH 时，经 `dshPluginUrl/Token` 代理到桌面插件 17890，语音与回复显示在当前 DSH 桌面会话 | 已实测 |
| 豆包工作 | `uia` + 专用提取器 | 已实测 |
| ChatGPT / Codex 桌面端 | `uia` + ProseMirror 焦点 + 专用提取器 | 已验证 |
| Qoder CN | `uia` + 回合配对提取器 | 已实测 |
| 微信 | `uia` 仅精确写入，不自动回车 | 已实测 |
| Word / WPS / 文本编辑器 / 表格单元格 | 通用 `uia` 可编辑框 | 已实测 Notepad；只写入，不自动回车，不读取回复 |

其他网页 AI 可在 `profiles.local.json` 补充规则；未验证的网页配置默认禁止自动发送。

图片/文件附件：豆包工作、DSH 宿主插件、WorkBuddy 桌面端、ChatGPT/Codex 桌面端已接通；`/voice/image` 和 `/voice/file` 都支持可选 `prompt`，附件校验后会把说明写入同一输入框再按一次回车，旧客户端不带 `prompt` 时保持原行为。独立 WiFi 桥代理 DSH 时目前只转发 `/voice/text`，独立模式下的 DSH 附件仍为文字限定。WorkBuddy 桌面端通过安全剪贴板粘贴并盲发、从本地会话读回复；ChatGPT/Codex 桌面端通过 UIA 校验附件节点后发送，并按图片模式提取回复。WorkBuddy 的文件和“选文件发图片”已完成端到端实测。Orca 当前仅支持文字，附件能力保持关闭。

## 独立运行

```powershell
# 1. 安装依赖
npm.cmd install --omit=dev

# 2. 复制配置并填写随机 token
Copy-Item bridge.config.example.json bridge.config.local.json
# 修改 bridge.config.local.json 中的 token

# 3. 启动
node standalone.mjs
```

正式环境统一由 `pc_bridge\control.ps1 -Action start` 启动、停止和巡检；直接运行 `node standalone.mjs` 仅用于开发。

WorkBuddy 桌面端直接操作当前 WorkBuddy 桌面窗口，并从 `%USERPROFILE%\.workbuddy-ai\projects\*\*.jsonl` 读取本轮回复。Orca 桌面端通过 ProseMirror 输入框发送，发送前记录 `%APPDATA%\orca\agent-session-domain.db` 的行号基线，发送后只取本轮 `turn` 完成后最后一条 `assistant_prose` 正文，跳过推理、工具调用、进度提示和界面时间戳；读取器会等待正文修订与完成状态稳定后再返回，避免把流式片段当成最终回复；该读取器使用 Node.js 22.5+ 内置的 `node:sqlite`。独立 WiFi 桥的 DSH 前台请求配置 `dshPluginUrl`（本机为 `http://127.0.0.1:17890`）与 `dshPluginToken` 后，会转发到 DSH 桌面 `/voice/text`，回复通过同一桥回传。旧 CodeBuddy CLI 后台通道已整体删除。ChatGPT/Codex 文字发送前会执行双次 UIA 忙碌预检；窗口忙或界面不可读时直接拒绝，不尝试盲写。若 SendInput 返回部分事件失败，会在 1.6 秒内轮询读取当前输入框文本；确认全文作为本次新内容落入输入框时继续执行回车，只有文字不完整才返回失败。回复提取优先按完整文档文本定位本轮问题，只取最后一段正式回复，并排除右侧编辑器、工具执行状态和离屏残留按钮。

## 作为 DSH 插件

`index.js` 仍导出 `name`、`inject` 与 `apply(ctx, config)`，可由 DSH/Cordis 加载；此时 DSH 会话通道可用。

## 测试

```powershell
npm.cmd test
```

测试覆盖听写、注册表、回复引擎、WorkBuddy/Orca 本地回复读取、ChatGPT 提取器、附件校验、注入器注册表、TLS、硬闸、指标和 HTTP 行为。

TLS 测试默认跳过；设置 `XIAOYI_TEST_CERT` 与 `XIAOYI_TEST_KEY` 后执行真实 HTTPS 测试。
