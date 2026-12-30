# 小逸语音桥 0.4.0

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
| DSH / DeepSeek | DSH 插件为 `dsh-api`；独立 WiFi 桥检测到前台 DSH 时，经 `dshPluginUrl/Token` 代理到桌面插件 17890，语音与回复显示在当前 DSH 桌面会话 | 已实测 |
| 豆包工作 | `uia` + 专用提取器 | 已实测 |
| ChatGPT / Codex 桌面端 | `uia` + ProseMirror 焦点 + 专用提取器 | 已验证 |
| Qoder CN | `uia` + 回合配对提取器 | 已实测 |
| 微信 | `uia` 仅精确写入，不自动回车 | 已实测 |
| Word / WPS / 文本编辑器 / 表格单元格 | 通用 `uia` 可编辑框 | 已实测 Notepad；只写入，不自动回车，不读取回复 |

其他网页 AI 可在 `profiles.local.json` 补充规则；未验证的网页配置默认禁止自动发送。

图片/文件附件：豆包工作、DSH 插件、WorkBuddy 桌面端、ChatGPT/Codex 桌面端已接通；WorkBuddy 桌面端通过安全剪贴板粘贴并盲发、从本地会话读回复；ChatGPT/Codex 桌面端通过 UIA 校验附件节点后发送，并按图片模式提取回复。WorkBuddy 的文件和“选文件发图片”已完成端到端实测。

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

也可以使用 `start_voice_bridge.ps1` 自动生成随机 token、后台启动并写日志。

WorkBuddy 桌面端默认直接操作当前 WorkBuddy 桌面窗口，并从 `%USERPROFILE%\.workbuddy-ai\projects\*\*.jsonl` 读取本轮回复；不再默认转交 CLI。读取时只认本次发送后新增的真实用户消息，忽略 `<cb_summary>` 上下文摘要和早于本次监听的旧消息，避免串到别的会话或上一轮回复。独立 WiFi 桥的 DSH 前台请求配置 `dshPluginUrl`（本机为 `http://127.0.0.1:17890`）与 `dshPluginToken` 后，会转发到 DSH 桌面 `/voice/text`，回复通过同一桥回传；这条 DSH 路径不会退回后台 CLI。显式 DeepSeek 独立通道仍可使用 CodeBuddy CLI，默认入口：
`%APPDATA%\npm\node_modules\@tencent-ai\codebuddy-code\bin\codebuddy`，
也可在配置中用 `codebuddyEntry` 指定。

## 作为 DSH 插件

`index.js` 仍导出 `name`、`inject` 与 `apply(ctx, config)`，可由 DSH/Cordis 加载；此时 DSH 会话通道可用。

## 测试

```powershell
npm.cmd test
```

测试覆盖听写、注册表、回复引擎、CodeBuddy JSON 解析、ChatGPT 提取器、附件校验、注入器注册表、TLS 和 HTTP 行为。

TLS 测试默认跳过；设置 `XIAOYI_TEST_CERT` 与 `XIAOYI_TEST_KEY` 后执行真实 HTTPS 测试。
