# 小逸鸿蒙版（HarmonyOS NEXT）

当前版本：1.1.0（versionCode 1000001），面向 Mate60 / HarmonyOS NEXT。

## 已实现

- CoreSpeechKit 离线中文识别与离线 TTS；`online: 1` 在本地 SDK 文档中表示离线模式。
- 通过 HTTPS + 口令访问小逸语音桥；地址和口令在应用设置里修改并持久化。
- 对当前电脑 `192.168.31.64` 内置自签 CA 与 SPKI 公钥固定指纹，防止局域网中间人冒充。
- 统一 `/voice/dictate` 发送、`/voice/dictate/reply` 拉取回复，支持 DSH、豆包、Qoder、元宝、桌面 ChatGPT 等桥已识别目标。
- 拍照、选文件、直接粘贴文字发送。
- 手动词库新增完整词条；一次性最长匹配；自动学习仅在发送成功后保存；词条作为 `sysGeneralLexicon` 热词参与识别。
- 环形 PCM 缓冲、资源释放、TTS requestId 对齐、断网同编号重试一次、95 秒总超时。
- 版本 1.1.0，release 构建不含 sourceMaps。
- 主界面按安卓版统一：AI语音助手标题、副标题、无独立状态标签、卡片式“你 / AI”、单个主按钮、清除键和“拍照给AI / 选文件发给AI / 词库”三按钮布局。

## 构建

交换区源码路径包含中文，CLT/Hvigor 需要 ASCII 构建副本：

1. 将 `entry/src/main/ets`、`entry/src/main/resources`、`AppScope/app.json5` 同步到 `C:\Users\dhs51\xiaoyi-harmony`。
2. `subst Y: D:\DSH工作区\xiaoyi-voice\harmony` 提供 CLT 工具路径。
3. 设置 `DEVECO_CLI_CLT_PATH=Y:/clt/command-line-tools`。
4. 设置 `JAVA_HOME=D:\交换区\xiaoyi-voice-P30\tools\jdk17\jdk-17.0.21.1+2`。
5. 执行：

```powershell
node Y:/tools/package/dist/cli.js build --modules entry --product default --build-mode release
```

产物：`entry/build/default/outputs/default/entry-default-signed.hap`。

签名材料保存在 `C:\Users\dhs51\.ohos\config` 和 ASCII 构建副本的 `build-profile.json5`，交换区源码不包含签名口令。

## 当前产物

- 文件：`../dist/xiaoyi-harmony-mate60.hap`
- 版本：1.1.0
- 大小：121,212 字节
- SHA-256：`52E0E142DD4637AACD5E0029D4D166EA625D02CF6BAE6CA7159D90D43204849C`
- release、非 debug、无 sourceMaps

## 已知边界

- 当前仍是手机离线识别；原始音频上传电脑、由电脑大模型识别是下一阶段方案。
- 文件上传仍会整块读入内存；照片要求 JPEG。
- 更换电脑或桥证书时，需要同步更新内置 CA/公钥指纹或改用系统受信任证书。
- 尚未加入自动化 ohosTest 用例。
