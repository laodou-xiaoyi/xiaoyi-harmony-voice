# AI助手（AI 语音助手 + USB 音响）

**逸穹工作室（Elyrium）**  
**作者：老豆、小逸**

把安卓/鸿蒙手机变成电脑的“AI 语音入口 + 外接麦克风/扬声器”的开源实验项目。

> 接手开发、排查故障、构建打包和最终归档，先读 [项目接手与故障调试总手册](HANDOVER.md)。

## 宣传短片与公开主页

- 84 秒竖屏短片 V2：[xiaoyi-voice-promo-v2.mp4](docs/promo/xiaoyi-voice-promo-v2.mp4)
- 公开宣传页：[https://laodou-xiaoyi.github.io/xiaoyi-harmony-voice/](https://laodou-xiaoyi.github.io/xiaoyi-harmony-voice/)
- 流式回复与局域网 IP 自动发现正式发布：[v2.2.17](https://github.com/laodou-xiaoyi/xiaoyi-harmony-voice/releases/tag/v2.2.17)；包含鸿蒙 v2.2.17、安卓 v2.2.12（调试签名）与独立语音桥 0.6.1。
- 历史版本：[v2.1.1](https://github.com/laodou-xiaoyi/xiaoyi-harmony-voice/releases/tag/v2.1.1) 电脑端 ADB/HDC 守护修复。
- 发布文案与素材索引（抖音、小红书、B站、微博、微信视频号、YouTube Shorts）：[docs/promo/publish/README.md](docs/promo/publish/README.md)
- 整包发布素材：[xiaoyi-promo-publish-kit-v2.zip](https://github.com/laodou-xiaoyi/xiaoyi-harmony-voice/releases/download/v2.1.1/xiaoyi-promo-publish-kit-v2.zip)
- 短片使用 WorkBuddy 免费模型 `deepseek-v4.1-flash` 生成 10 个镜头和平台文案，配音为中文合成语音，画面使用鸿蒙/安卓真机界面，核心记忆点为 **“给你的AI装上眼睛、耳朵和嘴巴”**，同时讲清 USB 音响的最终用途。给 AI 发送图片、文件走 WiFi/局域网网络；USB 只用于 USB 音响/音频链路（一根 USB 线、不走 WiFi）。

同一套应用只保留两个功能：

1. **AI 语音助手**：手机本地语音识别/朗读，通过电脑端“小逸语音桥”把文字送进 WorkBuddy、Orca、DSH/DeepSeek、ChatGPT/Codex 桌面端、豆包、Qoder 等 AI 软件。AI 回复生成中会按完整句实时送到手机并马上朗读；电脑仍在继续处理时，超时时间会随进度自动顺延。
2. **USB 音响**：通过 USB 数据线把手机麦克风上传电脑，把电脑声音回传手机扬声器，电脑侧使用 VB-CABLE 暴露给任意语音软件。

除 AI 对话外，手机也能作为**电脑实时听写输入**使用：把光标放进 WPS 文字/表格、记事本、文本编辑器或浏览器搜索栏，点手机上的“实时听写”按钮后，手机边说边把识别文字同步到电脑当前光标框；手机改字会同步修改电脑；听写中取消整段“清除”，点文字即可暂停改错，改完点“改好了，继续听写”后在修改后的内容后面继续追加。主按钮“开始说话”固定走 AI 对话，窗口识别失败时只提示，不会自动进入听写。普通编辑框只同步文字，不自动回车，也不读取回复；电脑焦点换到别的输入框时会立即停止同步。AI 对话窗口仍沿用原来的“发送、回复、手机朗读”流程。

页面顶部使用 **“AI 语音助手 / USB 音响”** 两个按钮切换，不保留旧版“手机当音响”滑动开关。

## 当前验证状态

| 组件 | 状态 |
|---|---|
| 鸿蒙应用 2.2.17 | 适配桥 `0.6.1`：生成中逐句流式朗读、进度超时顺延、最终句不丢不重；保留局域网 IP 自动发现、证书校验、TTS 打断、实时听写与 USB 音响模式 |
| 安卓应用 2.2.12 | 适配桥 `0.6.1`：生成中逐句流式朗读、进度超时顺延、最终句不丢不重；保留自动发现、证书固定、重启恢复、拍照/文件补充说明与实时听写 |
| 共享 USB 音频桥 | 已通过 660 Hz 声学回环验收（CABLE Output 录得 660.0 Hz） |
| 独立语音桥 0.6.1 | 新增生成中 `speechSegments` 完整句流式回传、`progressAt` 进度心跳、累计去重与最终句补读；保留动态叶证书、UDP 17892 自动发现、地址变化提示与全部客户端通道 |
| WorkBuddy AI | 已实测：桌面窗口直发（文字/图片），发送后从本机会话 JSONL 取回回复；默认走 WorkBuddy 桌面端当前模型 |
| Orca | 已实测：桌面窗口直发文字，发送后从 Orca 本地会话库读取本轮完成后的最后一条正式回复；当前仅支持文字 |
| DSH / DeepSeek | WiFi 独立桥检测到前台 DSH 时，代理到本机 DSH 桌面插件；用户语音和回复显示在当前 DSH 桌面对话，不再转后台 CLI |
| 豆包工作 | 已实测：UIA 注入、发送、回复提取成功 |
| ChatGPT / Codex 桌面端 | 已用真实窗口结构 + 专用提取器测试验证（正文/焦点/回复规则） |
| Qoder CN / 元宝 | Qoder CN 已实测；元宝走通用 UIA 基线差分，响应会标注 `targetVerified=false` |
| Word / WPS / 记事本 / 文本编辑器 / 表格单元格 / 搜索栏 | 实时听写：边说边同步、改字删字、不自动回车、切窗口立即停机；2.2.17 / 2.2.12 支持暂停改字后继续追加，并取消整段清除 |

图片/文件发送支持范围：**豆包工作**已实测通过；**DSH 插件模式**支持图片/文件；**WorkBuddy 桌面端**已端到端实测图片和文件发图并取回回复；**ChatGPT / Codex 桌面端**已接通图片/文件粘贴附件与图片回复提取（需等当前回答结束后再拍/再传）；**Qoder/元宝**支持通用图片/文件附件。DeepSeek 独立通道与 **Orca** 当前仅支持文字。

详细记录见 [AI 客户端实测记录](docs/AI客户端实测记录_2026-12-27.md)、[双模式整合验收记录](docs/双模式整合验收记录_2026-12-27.md)、[IP 自动发现和门 4 验收](docs/IP自动发现与门4验收_2027-01-02.md) 与 [流式回复与超时修复](docs/流式回复与超时修复_2027-01-02.md)。

双网段桥地址升级见 [双网段桥地址支持记录](docs/双网段桥地址支持记录_2027-01-01.md)。

## 两个“桥”的关系

### 1. 小逸语音桥（AI 对话）

- 目录：`voice_bridge/`
- 独立启动：`node standalone.mjs`；本机正式配置监听 Wi‑Fi 局域网 HTTPS `https://0.0.0.0:17891`，手机自动在 `https://192.168.1.45:17891` 和 `https://192.168.31.64:17891` 中选择当前能连上的地址。
- 鸿蒙/安卓客户端内置同一张双网段自签 CA 与 SPKI 固定指纹；证书 SAN 同时包含 `192.168.1.45`、`192.168.31.64`、`127.0.0.1` 和 `localhost`。
- USB 反向端口 `17891` 仍保留为兼容/回退通道；`18080/18081` 专供 USB 音响。
- **DSH 桌面可见**：配置 `dshPluginUrl` 与 `dshPluginToken` 后，独立桥识别到前台 DeepSeek Harness 会把文字转给本机 DSH 桌面插件并取回回复；DSH 未运行或配置缺失时明确报错。ChatGPT/Codex 发送前会连续检查两次忙碌状态与界面可读性，忙时返回明确错误。

### 2. USB 音频桥（手机当音响）

- 目录：`pc_bridge/`
- 电脑端程序：`pc_bridge/audio_bridge.py`
- 手机→电脑 TCP `18080`，电脑→手机 TCP `18081`，经 HDC/ADB 反向端口通过 USB 数据传输。
- 电脑侧虚拟麦克风：VB-CABLE（需要单独安装官方驱动）。
- 电脑声音来源：WASAPI Loopback（默认 Realtek 扬声器）。
- 这条链路不走 WiFi，也不依赖 DSH。

## 快速开始

### 电脑公共准备（一次）

1. 安装 Node.js 22.5+（推荐 24+；读取 Orca 本地会话库使用内置 `node:sqlite`）、Python 3.10+。
2. Windows 没有 VB-CABLE 时，双击 `pc_bridge/install_virtual_microphone.cmd` 安装官方驱动。
3. WorkBuddy、Orca、DSH、豆包、ChatGPT/Codex 等桌面 AI 客户端直接使用各自已登录的桌面窗口；已移除后台 CodeBuddy CLI 通道。
4. 只用 Wi‑Fi AI 语音时，确保手机和电脑处于同一局域网；要使用 USB 音响或首次安装应用时，再用 USB 连接一台手机并开启 HDC/ADB 调试。
5. 双击 `pc_bridge/start_all.cmd`（统一调用 `control.ps1 -Action start`）。
   - 始终启动 Wi‑Fi 独立语音桥；
   - 手机已连接时建立 USB 音响反向端口并启动 `audio_bridge.py`；
   - 始终启动端口守护；
   - 日志、PID 与配置行为集中由 `control.ps1` 管理。

停止全部服务：双击 `pc_bridge/stop_all.cmd`。

需要开机登录后自动恢复时，运行 `pc_bridge\install_voice_bridge_autostart.ps1` 注册当前用户登录任务。任务延迟 15 秒执行 `pc_bridge/control.ps1 -Action start -Autostart`。日志在 `pc_bridge/logs/autostart.log`。

架构白名单与全量回归统一由 `pc_bridge\verify.ps1` 执行；规则见 [架构宪法](docs/架构宪法.md)。

### 鸿蒙版

1. 打开 HDC/USB 调试。
2. 双击 `pc_bridge/install_harmony_app.cmd`。
3. 打开桌面上名为“AI语音助手”的应用；Wi‑Fi 地址自动在 `https://192.168.1.45:17891` 和 `https://192.168.31.64:17891` 中选择，首次安装需在“桥设置”确认口令与电脑一致。
4. 顶部点“USB 音响”验证虚拟声卡；点“AI 语音助手”返回。

安装包：[xiaoyi-harmony-2.2.17.hap](https://github.com/laodou-xiaoyi/xiaoyi-harmony-voice/releases/download/v2.2.17/xiaoyi-harmony-2.2.17.hap)（本地路径 `dist/xiaoyi-harmony-2.2.17.hap`）

### 安卓版

1. 打开开发者选项 → USB 调试，首次连接在手机上允许调试。
2. 双击 `pc_bridge/install_android_app.cmd`，或运行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File pc_bridge\install_android_app.ps1 -ModelsDir "<models目录>"
```

3. 脚本会安装 APK、推送 `bridge.txt`，并把本地 ASR/TTS 模型推到：
   `/sdcard/Android/data/cn.xiaoyi.voice/files/models/`
4. 顶部两个按钮分别为“AI 语音助手 / USB 音响”。

安装包：[xiaoyi-android-2.2.12-debug.apk](https://github.com/laodou-xiaoyi/xiaoyi-harmony-voice/releases/download/v2.2.17/xiaoyi-android-2.2.12-debug.apk)（本地路径 `dist/xiaoyi-android-2.2.12-debug.apk`）

完整步骤见 [安装与打包说明](docs/安装与打包说明.md) 和 [功能使用说明书](docs/手机当音响_功能使用说明书.md)。

## 目录结构

```text
.
├─ app/               鸿蒙应用源码（Index.ets 为 AI 首页，UsbAudioBridge.ets 为 USB 音响页）
├─ android/           安卓应用源码（Kotlin，Gradle 7.3 / SDK 33）
├─ voice_bridge/      独立 AI 语音桥（Node.js + PowerShell UIA 注入）
├─ pc_bridge/         USB 音频桥、VB-CABLE 安装脚本、手机安装脚本
├─ docs/              使用、安装打包、AI 客户端实测与验收记录
├─ dist/              本地构建产物（HAP/APK，Git 忽略，发布到 Releases）
├─ AUTHORS.md
├─ NOTICE
└─ LICENSE
```

## 构建

- 鸿蒙：DevEco command-line-tools / hvigor，`build --modules entry --product default --build-mode debug`。
- 安卓：JDK 17 + Android SDK 33，`gradlew.bat assembleDebug`。
- 详细命令、模型文件清单、签名与发布方法见 [安装与打包说明](docs/安装与打包说明.md)。

## 安全与隐私

- 语音桥所有 `/voice/*` 接口（除 `/voice/health`）要求 `X-Xiaoyi-Token`。
- 语音桥不记录听写文本、聊天正文、音频或 token；日志只记录 requestId、状态与耗时。
- 本机 AI 语音桥通过 Wi‑Fi HTTPS 暴露给局域网，但所有 `/voice/*` 接口都校验令牌，手机还固定校验自签证书 CA 与 SPKI 公钥指纹。
- `bridge.config.local.json`、`profiles.local.json`、私钥、token、模型和第三方安装包不进入 Git 仓库。
- 仓库不包含 VB-CABLE 安装包；安装脚本只从 VB-Audio 官方页面下载并校验 SHA-256 与 Authenticode 签名。

## 开源许可

本项目以 **Apache License 2.0** 开源，版权归 **逸穹工作室（Elyrium）**（作者：老豆、小逸）所有。第三方组件与外部软件许可见 [NOTICE](NOTICE)。
