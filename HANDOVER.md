# 小逸 AI 语音助手 · 项目接手与故障调试总手册

> 最终功能验收版：2027-01-01（归档文档：2027-01-02）
>
> 主工作目录：D:\小逸手机音响
>
> 最终交付版本：鸿蒙应用 2.2.17 / 安卓应用 2.2.12 / 独立语音桥 0.6.1

这份文档面向以后接手这个项目的人或 AI。先读本页，再读 docs\架构宪法.md 和 README.md，可以避免大部分误操作。

## 0. 先记住最重要的 10 件事

1. 唯一正式主目录是 D:\小逸手机音响；其他 D 盘目录是旧版本、快照、独立实验或另一套硬件项目，不要混着改。
2. 两条链路严格分开：
   - AI 语音助手（听写 → AI → 语音回复）走 WiFi / 局域网 HTTPS 17891。
   - USB 音响（手机麦克风 ↔ 电脑声音）走 USB 数据线，经 HDC/ADB 反向端口 18080 / 18081。
3. 当前语音桥监听电脑当前局域网地址，并用 UDP 17892 自动发现；鸿蒙 2.2.17 / 安卓 2.2.12 会先尝试已保存地址，失败后校验新地址并切换，同时保留 192.168.1.45 / 192.168.31.64 兼容。
4. 正式启动入口是 pc_bridge\start_all.cmd（内部调用 control.ps1 -Action start）；停止入口是 stop_all.cmd；状态查看用 control.ps1 -Action status。
5. 语音桥的正式配置在 voice_bridge\bridge.config.local.json，HTTPS 证书和私钥在 voice_bridge\tls\。这些文件被 Git 忽略，不要提交或公开。
6. 手机 AI 语音助手需要电脑端目标 AI 窗口在前台并点进输入框；不要在普通文档窗口中发 AI 对话。
7. 每次修改后必须运行 pc_bridge\verify.ps1；涉及鸿蒙应用时运行 verify.ps1 -HarmonyBuild。它会执行全量测试、架构预算和构建。
8. 架构硬预算：运维工具 ≤ 17、HTTP 路由 ≤ 10、目标 profile ≤ 7、主链源码行数 ≤ 8562。不要绕过 tools.manifest.json 和 verify.ps1。
9. 手机安装或测试前先保存草稿：应用里的听写/编辑内容只是页面内存状态，重启应用或覆盖安装后会丢失。
10. 出现故障先看日志和真实端口/设备状态，不要先删代码或反复重装。

## 1. D 盘相关目录分别是什么

| 目录 | 作用 | 状态 |
|---|---|---|
| D:\小逸手机音响 | 唯一正式 Git 主仓库，代码/文档/构建脚本/最终安装包来源 | 当前最终版 |
| D:\小逸手机音响-最终归档 | 本次做的最终版本归档、安装包、运行环境备份和模型包 | 本次归档 |
| D:\小逸手机音响-release\v2.2.0-20261228 | 2026-12-28 的 v2.2.0 历史发布包 | 旧版本，仅回滚参考 |
| D:\小逸手机音响-snapshots | 2026-12-30 / 12-31 的旧配置与 TLS 快照 | 历史快照，不代表当前证书 |
| D:\wifi音响测试 | 独立的 WiFi 音频可行性测试项目、协议草案和实验记录 | 独立实验，不要改正式桥 |
| D:\小逸AI语音小音箱 | 早期桌面 AI 小音箱产品定位讨论稿 | 调研资料 |
| D:\AI语音音箱 | 另一套硬件桌面音箱复刻项目（原理图、BOM、照片、视频） | 与手机软件项目分开 |
| D:\DSH工作区\xiaoyi-voice | 鸿蒙工具链、Android SDK、构建下载缓存等 | 工具/缓存 |
| D:\交换区\xiaoyi-voice-P30\dictation-mvp-artifacts\phone\new-phone-kit\models | 安卓端离线语音模型原始位置（约 370 MB） | 已复制进最终归档 |

## 2. 最终版本与产物

| 组件 | 版本 | 位置 |
|---|---|---|
| 鸿蒙应用 | 2.2.17（versionCode 2021700） | D:\小逸手机音响\app\dist\xiaoyi-harmony-2.2.17.hap |
| 安卓应用 | 2.2.12（versionCode 2021200） | D:\小逸手机音响\dist\xiaoyi-android-2.2.12-debug.apk |
| 独立语音桥 | 0.6.1 | D:\小逸手机音响\voice_bridge |
| USB 音频桥 | 随仓库 pc_bridge\audio_bridge.py | D:\小逸手机音响\pc_bridge |

最终产物校验值：

- 鸿蒙 HAP SHA-256：C3884D0505A7C2EE755003619C90290462D1263C5DF2A04ADF7E29A615D7FC4D
- 安卓 APK SHA-256：BF4AD4B0626BDED173F89C62AB3FA6AB899375AD6914DBD77900BA45F37ADAC0

最终功能 Git 提交：e83b3d4（feat: support dual LAN bridge addresses）。之前的回复修复提交：cd7bceb（Orca 最终正文修订）、e1f46ba（ChatGPT/Codex 注释引用消息）。

## 3. 系统结构

### 3.1 AI 语音助手链路（WiFi）

~~~text
手机本地 ASR
  -> WiFi HTTPS 17891 /voice/dictate
  -> 电脑端 voice_bridge（Node.js）
  -> 识别当前前台 AI 窗口 / DSH 宿主
  -> UIA 或本机会话库取回最终回复
  -> 手机显示并本地 TTS 朗读
~~~

### 3.2 USB 音响链路（USB 数据线）

~~~text
手机麦克风 -> TCP 18080 -> PC audio_bridge -> VB-CABLE CABLE Input（虚拟麦克风）
电脑系统声音 -> WASAPI Loopback -> TCP 18081 -> 手机扬声器
~~~

USB 端口通过 hdc rport（鸿蒙）或 adb reverse（安卓）建立。PCM 音频不依赖 WiFi，也不依赖语音桥。

### 3.3 目标 AI 客户端（7 个 profile）

| profile | 发送与回复来源 |
|---|---|
| workbuddy | UIA SendInput；从本机 JSONL 会话文件读取本轮回复 |
| orca | UIA SendInput；从 Orca 本地 SQLite 会话库读取本轮完成后的最后正式正文 |
| chatgpt-desktop | UIA 文档文本抽取；跳过注释占位符，去掉尾部“注释 N” |
| dsh | DSH 桌面插件 / 321 代理链路 |
| doubao | 豆包专用 UIA 附件与回复提取 |
| qoder | Qoder 回合配对提取 |
| yuanbao | 通用 UIA 基线差分，verified=false |

## 4. 启动、停止、状态、开机自启

~~~powershell
cd D:\小逸手机音响

# 启动语音桥 + 端口守护；手机在线时同时启动 USB 音频桥
pc_bridge\start_all.cmd

# 查看 17891 / 18080 / 18081 端口监听
powershell.exe -NoProfile -ExecutionPolicy Bypass -File pc_bridge\control.ps1 -Action status

# 停止全部
pc_bridge\stop_all.cmd
~~~

健康检查：

~~~powershell
curl.exe -sS --cacert voice_bridge\tls\bridge-cert.pem https://192.168.1.45:17891/voice/health
curl.exe -sS --cacert voice_bridge\tls\bridge-cert.pem https://192.168.31.64:17891/voice/health
~~~

正常结果应包含：ok=true、version=0.6.1、profiles=7。

开机登录自启：

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File pc_bridge\install_voice_bridge_autostart.ps1
~~~

日志位置：

- voice_bridge\logs\voice_bridge.out.log
- voice_bridge\logs\voice_bridge.err.log
- pc_bridge\logs\bridge.out.log
- pc_bridge\logs\bridge.err.log
- pc_bridge\logs\port_watchdog.log
- pc_bridge\logs\autostart.log

重要：开机自启时如果手机还没插上，control.ps1 可能跳过 USB 音频桥；之后 port_watchdog 只恢复反向端口，不会自动补起 audio_bridge.py。手机插上后运行一次 control.ps1 -Action start 即可恢复 USB 音响。

## 5. 三分钟体检流程

接手机或排查故障时，按顺序做：

1. 看端口和进程：

~~~powershell
pc_bridge\control.ps1 -Action status
Get-Process | Where-Object { $_.ProcessName -match 'node|python' }
~~~

2. 看手机连接：

~~~powershell
pc_bridge\tools\hdc.exe list targets
pc_bridge\tools\adb.exe devices
~~~

鸿蒙正常应显示设备号（如 2VD0223C27005776）。如果是 [Empty] 或 need connect-key，见第 6 节。

3. 看双地址 HTTPS：

~~~powershell
curl.exe -sS --cacert voice_bridge\tls\bridge-cert.pem https://192.168.1.45:17891/voice/health
curl.exe -sS --cacert voice_bridge\tls\bridge-cert.pem https://192.168.31.64:17891/voice/health
~~~

4. 看手机画面和布局：

~~~powershell
pc_bridge\tools\hdc.exe shell snapshot_display -f /data/local/tmp/now.jpeg
pc_bridge\tools\hdc.exe file recv /data/local/tmp/now.jpeg "$env:TEMP\now.jpeg"
pc_bridge\tools\hdc.exe shell uitest dumpLayout -p /data/local/tmp/now.json
pc_bridge\tools\hdc.exe file recv /data/local/tmp/now.json "$env:TEMP\now.json"
~~~

5. 看语音桥最近日志：

~~~powershell
Get-Content voice_bridge\logs\voice_bridge.out.log -Tail 30
Get-Content voice_bridge\logs\voice_bridge.err.log -Tail 20
~~~

6. 跑回归：

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File pc_bridge\verify.ps1
~~~

正常末尾应为 VERIFY_PASS，并显示 tools=17 routes=10 profiles=7 mainLines<=8562。

## 6. 故障排查手册

### 6.1 手机提示“连接中断…（2300028）”

2300028 对应 HarmonyOS 网络超时。语音桥日志通常没有收到请求。

检查顺序：

1. 看手机当前 WiFi IP：

~~~powershell
pc_bridge\tools\hdc.exe shell "ifconfig wlan0"
~~~

2. 看电脑所有 IPv4：

~~~powershell
Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' }
~~~

3. 看手机里保存的桥地址（不要把 token 发到聊天或提交 Git）：

~~~powershell
pc_bridge\tools\hdc.exe shell "cat /data/app/el2/100/base/cn.xiaoyi.voice.harmony/haps/entry/preferences/xiaoyi_config"
~~~

4. 在手机上测 TCP/TLS：

~~~powershell
pc_bridge\tools\hdc.exe shell "echo | openssl s_client -connect 192.168.1.45:17891 -servername 192.168.1.45 -brief"
pc_bridge\tools\hdc.exe shell "echo | openssl s_client -connect 192.168.31.64:17891 -servername 192.168.31.64 -brief"
~~~

处理：

- 手机与电脑不在同一网段：切回同一 WiFi，或把电脑新 IP 同时加入证书 SAN、BridgeSecurity 候选地址、Android BRIDGE_HOSTS 和安装脚本。
- 手机已连上但保存的是旧地址：鸿蒙 2.2.17 / 安卓 2.2.12 会自动发现、完整校验并更新；也可以手动进“桥设置”修改后保存。
- 电脑端健康检查也失败：看 voice_bridge 是否启动、17891 是否监听、tls 证书与配置是否匹配。
- 口令不对：把 voice_bridge\bridge.config.local.json 里的 token 同步到手机“桥设置”。

### 6.2 手机一直显示“处理中… / 还在想”

1. 看 voice_bridge.out.log 最后一条 requestId 是否处于 wait 状态。
2. 确认电脑端目标 AI 窗口仍在最前面、输入框有光标，并且没有被最小化或切走。
3. 检查目标 AI 是否处于忙碌状态：
   - ChatGPT/Codex 正在执行任务时，桥会先做忙检查。
   - WorkBuddy 回复从 JSONL 读取，最长可等 7 分钟。
   - Orca 回复等待完成 turn 和正文修订稳定后再返回。
4. 如果桥刚重启，手机旧 requestId 会变成 unknown requestId，这是正常的；重新说一句即可。
5. 如果目标窗口回复已出现但手机仍等待，检查对应提取器和日志：
   - WorkBuddy：检查 ~/.workbuddy-ai/projects/*/*.jsonl。
   - Orca：检查 %APPDATA%\orca\agent-session-domain.db，以及 voice_bridge\orca_desktop.js。
   - ChatGPT/Codex：检查窗口 UIA 文档文本、是否仍在生成、用户消息是否带注释引用块。

### 6.3 “点一下，开始说话”发暗、点不动

这是鸿蒙应用 Async 初始化未完成导致 ready=false，按钮被禁用，可能发生在应用后台切换、USB 模式返回或初始化卡住以后。

立即恢复：

~~~powershell
pc_bridge\tools\hdc.exe shell aa force-stop cn.xiaoyi.voice.harmony
Start-Sleep -Milliseconds 500
pc_bridge\tools\hdc.exe shell aa start -a EntryAbility -b cn.xiaoyi.voice.harmony
~~~

注意：重启应用会清空页面内存中的草稿。重启前先用 uitest dumpLayout 保存 TextArea 内容；恢复方法见 6.7。

如果重启后仍发暗，检查麦克风权限、ASR/TTS 系统服务是否正常，查看 hilog 中 cn.xiaoyi.voice.harmony 的错误。

### 6.4 USB 音响没声音

按顺序检查：

1. 电脑端是否有 audio_bridge.py 进程，18080 / 18081 是否监听：

~~~powershell
pc_bridge\control.ps1 -Action status
Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -in 18080,18081 }
~~~

2. 手机 USB 端口转发是否存在：

~~~powershell
pc_bridge\tools\hdc.exe fport ls
# 安卓：
pc_bridge\tools\adb.exe reverse --list
~~~

3. 看 pc_bridge\logs\bridge.out.log：

~~~text
[bridge] listening 127.0.0.1:18080
[bridge] listening 127.0.0.1:18081
[bridge] 电脑声音来源：... [Loopback]
[bridge] 手机麦克风输出设备：CABLE Input ...
[bridge] client connected on 18080 / 18081
[bridge] mic rate=... B/s rms=... speaker rate=... clients=1
~~~

4. 如果 audio_bridge.py 没运行，先确认手机已连接，再运行：

~~~powershell
pc_bridge\control.ps1 -Action start
~~~

5. 如果客户端数一直是 0：手机切到“USB 音响”页；重新插拔数据线；确认不是仅充电线。
6. 如果扬声器没有声音：确认电脑正在播放声音，电脑回环设备不是静音；检查 VB-CABLE 是否安装。

### 6.5 HDC 看不到手机 / need connect-key / [Empty]

1. 确认数据线支持传输，手机已解锁，USB 调试/HDC 调试已打开。
2. 看 Windows 设备管理器是否有 HDC Interface。
3. 重启 HDC 服务：

~~~powershell
pc_bridge\tools\hdc.exe kill -r
Start-Sleep -Seconds 1
pc_bridge\tools\hdc.exe list targets -v
~~~

4. 如果 Windows 能看到 HUAWEI 手机但 hdc 没有目标，重新插拔 USB 或在手机通知栏切换 USB 模式（传输文件/调试）。
5. 安卓 unauthorized：在手机上点“允许 USB 调试”。

### 6.6 语音桥回复错内容、截断或串会话

- **Orca 长回复只回两个字**：已由 voice_bridge 0.5.8 修复。Orca 用户消息 itemId 在 JSON 顶层，turn 的 userItemId 在 body；读取器必须按 itemId 配对，并等 turn completed 后正文修订稳定 600ms。
- **Orca 把界面时间戳、按钮、进度提示当回复**：不能用 UIA 基线差分；必须走 orca_desktop.js 读取 SQLite。
- **ChatGPT/Codex 用户消息带“注释”引用块后手机卡住**：已由 0.5.9 修复。提取文档时要跳过 U+FFFC 占位符，并清理行尾“注释 N”。
- **WorkBuddy 错拿别的会话回复**：按本轮 user_query 和 conversationRequestId 配对，多个候选时按最近时间选择。
- 调试时不要只看手机显示；同时看 voice_bridge.out.log 的 requestId、候选字符数和目标名。

### 6.7 手机草稿丢失与恢复

应用的听写/TextArea 草稿不写入持久化存储。覆盖安装、强杀应用、切换系统回收后可能丢失。

保存草稿：

~~~powershell
pc_bridge\tools\hdc.exe shell uitest dumpLayout -p /data/local/tmp/ui.json
pc_bridge\tools\hdc.exe file recv /data/local/tmp/ui.json "$env:TEMP\ui.json"
~~~

在 ui.json 中找到 type=TextArea 的 text 字段并保存。

恢复草稿：

~~~powershell
pc_bridge\tools\hdc.exe shell "uitest uiInput inputText 630 815 '要恢复的文字'"
pc_bridge\tools\hdc.exe shell "uitest uiInput keyEvent 2050"
pc_bridge\tools\hdc.exe shell "uitest uiInput keyEvent 2055"
pc_bridge\tools\hdc.exe shell "uitest uiInput keyEvent Back"
~~~

最后的空格 + 退格用于触发 ArkUI 的 onChange，让主按钮恢复为“发送”；否则只改变了 TextArea 的显示文本，状态未更新。

### 6.8 证书或电脑 IP 变更

当前证书 SAN：

~~~text
IP:192.168.1.45
IP:192.168.31.64
IP:127.0.0.1
DNS:localhost
~~~

当前 SPKI SHA-256 pin：

~~~text
m9xTsOa846pcq3PsWNhvjjlu2a8Ow5XWWPo+T4IMAEY=
~~~

更换证书时：

1. 备份 voice_bridge\tls\ 下当前证书和私钥。
2. 生成新的自签证书，SAN 必须包含所有要访问的局域网 IP、127.0.0.1、localhost。
3. 用证书公钥计算 SPKI SHA-256 Base64。
4. 同步更新：
   - app\entry\src\main\ets\common\BridgeSecurity.ets（CA PEM、pin、候选地址）
   - android\app\src\main\res\raw\xiaoyi_bridge_ca.pem
   - android\app\src\main\java\com\k2fsa\sherpa\onnx\VoiceActivity.kt（pin、BRIDGE_HOSTS、默认地址）
5. 重新构建鸿蒙 HAP 和安卓 APK，并安装到手机；旧客户端旧 pin 不会通过新证书校验。
6. 重启语音桥，用 curl --cacert 分别验证每个 IP。

## 7. 构建与安装

### 7.1 鸿蒙 2.2.17

~~~powershell
cd D:\小逸手机音响
powershell.exe -NoProfile -ExecutionPolicy Bypass -File pc_bridge\verify.ps1 -HarmonyBuild
~~~

构建脚本会把 app 源码复制到 C:\Users\dhs51\xiaoyi-harmony，调用 DevEco CLT 生成：

~~~text
C:\Users\dhs51\xiaoyi-harmony\entry\build\default\outputs\default\entry-default-signed.hap
~~~

复制最终包：

~~~powershell
Copy-Item C:\Users\dhs51\xiaoyi-harmony\entry\build\default\outputs\default\entry-default-signed.hap app\dist\xiaoyi-harmony-2.2.17.hap -Force
Copy-Item app\dist\xiaoyi-harmony-2.2.17.hap dist\xiaoyi-harmony-2.2.17.hap -Force
~~~

安装到鸿蒙手机：

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File pc_bridge\install_phone_app.ps1
~~~

签名材料在当前用户的 C:\Users\dhs51\.ohos\config 和 ASCII 构建副本；换电脑需要用 DevEco 重新签名。

### 7.2 安卓 2.2.12

需要的环境：

- JDK 17：D:\DSH工作区\xiaoyi-voice\tools\jdk17\jdk-17.0.21.1+2
- Android SDK：D:\DSH工作区\xiaoyi-voice\tools\android-sdk
- Android 模型目录：D:\交换区\xiaoyi-voice-P30\dictation-mvp-artifacts\phone\new-phone-kit\models（约 370 MB）

构建：

~~~powershell
$env:JAVA_HOME = 'D:\DSH工作区\xiaoyi-voice\tools\jdk17\jdk-17.0.21.1+2'
$env:ANDROID_HOME = 'D:\DSH工作区\xiaoyi-voice\tools\android-sdk'
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
cd D:\小逸手机音响\android
.\gradlew.bat assembleDebug --no-daemon
~~~

产物：

~~~text
android\app\build\outputs\apk\debug\app-debug.apk
~~~

复制到 dist\xiaoyi-android-2.2.12-debug.apk。

安装到安卓手机（手机需 ADB 授权）：

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File pc_bridge\install_android_app.ps1 -ModelsDir "D:\交换区\xiaoyi-voice-P30\dictation-mvp-artifacts\phone\new-phone-kit\models"
~~~

脚本会安装 APK、写入 bridge.txt、推送模型并启动应用。华为/部分国产系统会弹安装安全确认，需要手动点继续并输入锁屏密码。

## 8. 全量回归与架构红线

~~~powershell
cd D:\小逸手机音响\voice_bridge
cmd /c npm test
cd ..
powershell.exe -NoProfile -ExecutionPolicy Bypass -File pc_bridge\verify.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File pc_bridge\verify.ps1 -HarmonyBuild
~~~

verify.ps1 会同时检查：

- 操作工具数量与 architecture\tools.manifest.json 一致
- HTTP 路由数量与 manifest 一致
- profiles.json 目标数量与 manifest 一致
- PowerShell/JavaScript 语法
- voice_bridge 全部单元测试
- 主链源码总行数不超过 8562
- 运行中的 /voice/health 有指标
- 可选鸿蒙 release 构建

不要为了让测试通过而扩大 manifest 预算、加新 HTTP 路由、加新工具或绕过 verify.ps1。

## 9. 关键文件索引

| 文件 | 作用 |
|---|---|
| voice_bridge\index.js | 语音桥 HTTP 服务器、请求去重、目标路由、回复监听主链 |
| voice_bridge\profiles.json | 7 个 AI 客户端匹配规则 |
| voice_bridge\registry.js | 注册表与前台窗口匹配 |
| voice_bridge\dictation.js + win_injector.ps1 | SendInput 写入、发送、UIA/剪贴板能力 |
| voice_bridge\uia_client.js + uia_worker.ps1 | 常驻 UIA 窗口/快照读取 |
| voice_bridge\reply_engine.js + chatgpt_desktop_extract.js | 通用 UIA 回复与 ChatGPT/Codex 提取 |
| voice_bridge\workbuddy_desktop.js | WorkBuddy 本机 JSONL 回复配对 |
| voice_bridge\orca_desktop.js | Orca 本地 SQLite 最终正文读取 |
| pc_bridge\audio_bridge.py | USB 双向音频桥 |
| pc_bridge\control.ps1 | 启动/停止/状态、开机启动核心脚本 |
| pc_bridge\port_watchdog.ps1 | 守护 HDC/ADB 反向端口 |
| pc_bridge\verify.ps1 | 全量回归与架构门禁 |
| pc_bridge\install_phone_app.ps1 | 鸿蒙 HAP 安装 |
| pc_bridge\install_android_app.ps1 | 安卓 APK、bridge.txt、模型安装 |
| app\entry\src\main\ets\pages\Index.ets | 鸿蒙主页、ASR/TTS、WiFi 探测、发送/回复 |
| app\entry\src\main\ets\pages\UsbAudioBridge.ets | 鸿蒙 USB 音响页 |
| app\entry\src\main\ets\common\BridgeSecurity.ets | 鸿蒙内置 CA、SPKI pin、候选地址 |
| app\entry\src\main\ets\common\BridgeDiscovery.ets | 鸿蒙 UDP 自动发现、同连接 CA/SAN/SPKI/health 校验 |
| voice_bridge\network\ | 电脑端 IP 检测、兼容叶证书轮换、UDP 17892 发现 |
| pc_bridge\notify\ | 地址变化桌面提示与手机端协议/接入测试 |
| android\app\src\main\java\com\k2fsa\sherpa\onnx\VoiceActivity.kt | 安卓主页、ASR/TTS、桥地址探测与 SSL pin |
| android\app\src\main\java\com\k2fsa\sherpa\onnx\bridge\ | 安卓自动发现、TLS 校验与状态机 |
| android\app\src\main\java\com\k2fsa\sherpa\onnx\UsbAudioBridgeActivity.kt | 安卓 USB 音响页 |
| architecture\tools.manifest.json | 架构预算与白名单 |
| docs\架构宪法.md | 不可绕过的最高约束 |
| docs\IP自动发现与门4验收_2027-01-02.md | 本轮自动发现与鸿蒙、安卓真机验收记录 |
| docs\流式回复与超时修复_2027-01-02.md | 生成中逐句流式朗读、超时顺延、最终句补读与去重验收记录 |

## 10. 回滚与备份

- 最终功能提交：以 Git 标签 `v2.2.17` 指向的提交为准。
- 更早可用版本：D:\小逸手机音响-release\v2.2.0-20261228（含 v2.2.0 HAP/APK/源码 zip/bundle）。
- 旧 TLS 与配置快照：D:\小逸手机音响-snapshots\20261230-pre-fractal、20261231-pre-image-prompt。
- 本次证书轮换前的证书/私钥：voice_bridge\tls\backup-20270101。
- 本次最终归档：D:\小逸手机音响-最终归档\20270101_最终验收版，内含完整源码、Git bundle、最终安装包、运行环境备份、安卓模型包和本手册。

如果要把项目恢复到全新电脑：

1. 用归档里的 Git bundle 或 source zip 恢复项目目录。
2. 复制归档的本机运行环境备份中 bridge.config.local.json、bridge-tls、tools、node_modules、.venv 到工程对应位置。
3. 安装 Node.js 22.5+、Python 3.10+；如 .venv 在其他路径不可用，运行 pc_bridge\install_deps.ps1。
4. 手机端安装对应 HAP/APK；安卓安装时用归档里的 models 目录。
5. 运行 control.ps1 -Action start 和 verify.ps1。

## 11. 已知边界和不要做的事

- Orca 当前仅支持文字，开附件前需要重新实测并修改 profile。
- 安卓 2.2.9 及更早版本内置旧证书 pin，与 2027-01-01 轮换后的证书不兼容；使用安卓手机前必须安装 2.2.10 或更新的 2.2.12 APK。
- 开机时手机不在线，USB 音频桥可能被跳过；port_watchdog 只恢复端口，不启动音频桥。
- 手机草稿不是持久状态，重装/强杀前先保存。
- 不要把 bridge.config.local.json、tls 私钥、token、keystore、模型和第三方 exe/dll 提交到 Git。
- 不要用 UIA 基线差分读 Orca 回复；不要把 Android 的 SSH/HTTPS 关闭或改用明文局域网。
- 不要同时连接多台手机做安装脚本，脚本一次只处理一台。
- 不要在普通文档/浏览器输入框上按 AI 对话流程直接回车发送。

## 12. 接手后的第一轮检查清单

- [ ] git status 干净，HEAD 在最终提交或其后
- [ ] control.ps1 -Action status 显示 17891、18080、18081（USB 连接时）
- [ ] 活动局域网 IP 的健康检查返回 ok=true、version=0.6.1；UDP 17892 可响应
- [ ] 鸿蒙/安卓手机能识别、屏幕一致、草稿不丢
- [ ] voice_bridge\logs 无持续错误
- [ ] 重要修改后已运行 verify.ps1 和对应平台构建

最后一句话：先看真实端口、真实日志、真实设备状态，再做最小修改；不要靠猜和反复重装。
