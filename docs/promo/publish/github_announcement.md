# 宣传片 V2：给你的AI装上眼睛、耳朵和嘴巴

逸穹工作室（Elyrium）更新了 AI助手 宣传片 V2，作者：老豆、小逸。

**给你的AI装上眼睛、耳朵和嘴巴**——一部手机，既做 AI 的眼睛、耳朵、嘴巴，也做电脑的麦克风和音箱。

这次把产品到底解决什么问题讲清楚：

- **眼睛**：在手机上打开“拍照给 AI”，对准目标点“拍这张”，照片通过 WiFi/局域网网络直接送进电脑端 AI。安卓真机已验证豆包看图回答。
- **耳朵**：手机本地语音识别，把你说的话送进电脑端 AI，离线也能用。
- **嘴巴**：电脑端 AI 的回复传回手机，由系统直接朗读。
- **文件**：手机里的照片、文件经 WiFi/局域网网络从“选文件发给 AI”入口交给支持附件的 AI，不用先拷到电脑；当前真机验证的是豆包拍照图片通道，DSH 插件保留图片/文件能力。
- **电脑语音入口**：USB 音响不是为了放歌。电脑没有麦克风、没有音响时，一部手机同时充当麦克风和扬声器，完成桌面语音交互。

能力边界：豆包拍照图片通道已真机验证，WorkBuddy 桌面端图片/文件已端到端实测；ChatGPT/Codex 桌面端已接通图片/文件附件；DSH 插件保留图片/文件能力；DeepSeek 独立通道目前仅支持文字。

安卓走 ADB、鸿蒙走 HDC 反向端口；USB 音响音频链路一根 USB 线双向传输、不走 WiFi；拍照和文件走 WiFi 网络发送。

- 84 秒宣传片：https://github.com/laodou-xiaoyi/xiaoyi-harmony-voice/releases/download/v2.1.1/xiaoyi-voice-promo-v2.mp4
- 宣传主页：https://laodou-xiaoyi.github.io/xiaoyi-harmony-voice/
- 发布与下载：https://github.com/laodou-xiaoyi/xiaoyi-harmony-voice/releases/tag/v2.1.1
- 源码仓库：https://github.com/laodou-xiaoyi/xiaoyi-harmony-voice

欢迎试用并反馈真实设备、系统版本和问题现象。
