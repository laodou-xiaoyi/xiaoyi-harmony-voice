# 小逸鸿蒙版（HarmonyOS NEXT）

当前版本：2.2.17（versionCode 2021700），面向 Mate60 / HarmonyOS NEXT。

## 已实现

- CoreSpeechKit 离线中文识别与离线 TTS；`online: 1` 在本地 SDK 文档中表示离线模式。
- 默认通过 Wi‑Fi 局域网 HTTPS 访问电脑桥，自动在 `https://192.168.1.45:17891` 与 `https://192.168.31.64:17891` 中选择当前能连上的地址；口令在应用设置里修改并持久化。
- 两个局域网地址共用同一张双网段自签 CA 与 SPKI 公钥固定指纹，证书 SAN 同时包含 `192.168.1.45`、`192.168.31.64`、`127.0.0.1` 和 `localhost`。
- 统一 `/voice/dictate` 发送、`/voice/dictate/reply` 拉取回复，支持 DSH、豆包、Qoder、元宝、桌面 ChatGPT 等桥已识别目标；桌面 ChatGPT/Codex 回复按完整文档文本提取，只取最后一段正式回复。
- 拍照或选文件后先暂存：可继续说话或输入要求（如“看看图里有什么”“总结这个文件”），点“发送照片/文件 + 说明”才把附件和说明作为同一条消息交给桥；也支持“重拍/重新选文件”“直接发送”（图片默认“请看这张图片，简短回答。”，文件默认“请看这个文件，简短回答。”）“取消照片/文件”。发送失败时附件和说明会保留，可直接重试。
- 实时听写：主按钮固定走 AI 对话，只有用户点“实时听写”才调用 `/voice/live/start`；检测失败、AI 窗口或没有可写光标框时都不会进入听写。普通编辑框单段识别上限 60 秒，50 秒时自动无缝换段并保留全文，避免触发 CoreSpeechKit `1002200003`。
- 拍照、选文件、直接粘贴文字发送。
- 手动词库新增完整词条；一次性最长匹配；自动学习仅在发送成功后保存；词条作为 `sysGeneralLexicon` 热词参与识别。
- 环形 PCM 缓冲、资源释放、TTS requestId 对齐、断网同编号重试一次、7 分钟回复轮询超时；TTS 按 `CompleteResponse.type` 区分合成完成（0）与播放完成（1），播放中主按钮全程可停止朗读。
- 版本 2.2.17，release 构建不含 sourceMaps。
- 应用启动器名称为“AI语音助手”，图标使用逸穹 ELYRIUM A版（穹心·一旗星芒）分层图标资源。
- 主界面与 USB 音响页的切换开关、主按钮和功能按钮采用统一的微立体样式（上下渐变、亮边、轻投影）。
- 主界面：AI语音助手标题、副标题、卡片式“你 / AI”、单个主按钮、“拍照给AI / 选文件发给AI / 实时听写 / 词库”四入口；听写页和词库页都有返回 AI 助手按钮，系统返回键也能关闭。实时听写取消整段“清除”，点文字即可暂停改错，点“改好了，继续听写”后在修改后的内容后面继续追加。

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

- 文件：`dist/xiaoyi-harmony-2.2.17.hap` 与 `../dist/xiaoyi-harmony-2.2.17.hap`
- 版本：2.2.17
- SHA-256：`C3884D0505A7C2EE755003619C90290462D1263C5DF2A04ADF7E29A615D7FC4D`
- release、非 debug、无 sourceMaps

## 已知边界

- 当前仍是手机离线识别；原始音频上传电脑、由电脑大模型识别是下一阶段方案。
- 文件上传仍会整块读入内存；照片要求 JPEG。
- 更换电脑或桥证书时，需要同步更新内置 CA/公钥指纹或改用系统受信任证书。
- 尚未加入自动化 ohosTest 用例。
