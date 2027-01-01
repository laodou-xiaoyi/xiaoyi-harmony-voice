import { BusinessError } from '@kit.BasicServicesKit';
import { abilityAccessCtrl, common } from '@kit.AbilityKit';
import { router, window } from '@kit.ArkUI';
import { audio } from '@kit.AudioKit';
import { socket } from '@kit.NetworkKit';

const MIC_PORT: number = 18080;
const SPK_PORT: number = 18081;
const RECONNECT_DELAY_MS: number = 1500;
const MAX_SPEAKER_QUEUE: number = 50;

@Entry
@Component
struct UsbAudioBridge {
  @State status: string = '正在启动 USB 音频桥…';
  @State running: boolean = false;
  @State connected: boolean = false;

  private micSocket: socket.TCPSocket | undefined = undefined;
  private spkSocket: socket.TCPSocket | undefined = undefined;
  private capturer: audio.AudioCapturer | undefined = undefined;
  private renderer: audio.AudioRenderer | undefined = undefined;
  private pageDisposed: boolean = false;
  private starting: boolean = false;
  private generation: number = 0;
  private reconnectTimer: number = -1;
  private watchdogTimer: number = -1;
  private lastSpeakerAt: number = 0;
  private speakerQueue: ArrayBuffer[] = [];
  private speakerWriting: boolean = false;

  aboutToAppear(): void {
    this.pageDisposed = false;
    this.startBridge();
  }

  onPageShow(): void {
    this.pageDisposed = false;
    if (!this.running && !this.starting) this.startBridge();
  }

  onPageHide(): void {
    this.stopBridge('页面已切走，音频桥已停止');
  }

  aboutToDisappear(): void {
    this.pageDisposed = true;
    this.keepScreenOn(false);
    this.stopBridge('音频桥已停止');
  }

  private clearWatchdog(): void {
    if (this.watchdogTimer >= 0) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = -1;
    }
  }

  private startWatchdog(): void {
    this.clearWatchdog();
    this.lastSpeakerAt = Date.now();
    this.watchdogTimer = setInterval(() => {
      if (!this.running || !this.connected) return;
      if (Date.now() - this.lastSpeakerAt > 3500) {
        this.handleLinkLost('电脑音频桥无响应，正在重连…');
      }
    }, 1000);
  }

  private async keepScreenOn(enabled: boolean): Promise<void> {
    try {
      let ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      let win = await window.getLastWindow(ctx);
      await win.setWindowKeepScreenOn(enabled);
    } catch (e) {
    }
  }

  private clearReconnect(): void {
    if (this.reconnectTimer >= 0) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = -1;
    }
  }

  private scheduleReconnect(): void {
    if (this.pageDisposed || this.running || this.starting) return;
    this.clearReconnect();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = -1;
      if (!this.pageDisposed && !this.running && !this.starting) this.startBridge();
    }, RECONNECT_DELAY_MS);
  }

  private async ensureMicPermission(): Promise<boolean> {
    try {
      let at = abilityAccessCtrl.createAtManager();
      let ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      let res = await at.requestPermissionsFromUser(ctx, ['ohos.permission.MICROPHONE']);
      return res.authResults.length > 0 && res.authResults[0] === 0;
    } catch (e) {
      return false;
    }
  }

  private audioStreamInfo(): audio.AudioStreamInfo {
    return {
      samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_16000,
      channels: audio.AudioChannel.CHANNEL_1,
      sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE,
      encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW
    };
  }

  private async initRenderer(): Promise<void> {
    if (this.renderer) return;
    let info: audio.AudioRendererInfo = {
      usage: audio.StreamUsage.STREAM_USAGE_MUSIC,
      rendererFlags: 0
    };
    let opts: audio.AudioRendererOptions = {
      streamInfo: this.audioStreamInfo(),
      rendererInfo: info
    };
    this.renderer = await audio.createAudioRenderer(opts);
    await this.renderer.start();
  }

  private async startCapturer(): Promise<void> {
    if (this.capturer) return;
    let info: audio.AudioCapturerInfo = {
      source: audio.SourceType.SOURCE_TYPE_VOICE_RECOGNITION,
      capturerFlags: 0
    };
    let opts: audio.AudioCapturerOptions = {
      streamInfo: this.audioStreamInfo(),
      capturerInfo: info
    };
    let cap = await audio.createAudioCapturer(opts);
    this.capturer = cap;
    cap.on('readData', (buffer: ArrayBuffer) => {
      if (this.pageDisposed || !this.running) return;
      let tcp = this.micSocket;
      if (!tcp || !buffer || buffer.byteLength <= 0) return;
      let copy = buffer.slice(0);
      tcp.send({ data: copy }).catch((err: BusinessError) => {
        this.handleLinkLost('麦克风上传连接断开，正在重连…');
      });
    });
    await cap.start();
  }

  private async flushSpeaker(): Promise<void> {
    if (this.speakerWriting || !this.renderer) return;
    this.speakerWriting = true;
    try {
      while (this.running && this.renderer && this.speakerQueue.length > 0) {
        let buf = this.speakerQueue.shift() as ArrayBuffer;
        try {
          await this.renderer.write(buf);
        } catch (e) {
          this.handleLinkLost('扬声器播放失败，正在重连…');
          break;
        }
      }
    } finally {
      this.speakerWriting = false;
    }
  }

  private connectSocket(port: number, isMic: boolean): Promise<socket.TCPSocket> {
    return new Promise((resolve, reject) => {
      let tcp = socket.constructTCPSocketInstance();
      if (!isMic) {
        tcp.on('message', (info: socket.SocketMessageInfo) => {
          if (this.pageDisposed || !this.running || !info.message || info.message.byteLength <= 0) return;
          this.lastSpeakerAt = Date.now();
          if (this.speakerQueue.length >= MAX_SPEAKER_QUEUE) {
            this.speakerQueue.shift();
          }
          this.speakerQueue.push(info.message);
          this.flushSpeaker();
        });
      }
      tcp.on('close', () => {
        if (this.running && !this.pageDisposed) {
          this.handleLinkLost('USB 音频链路断开，正在重连…');
        }
      });
      let opts: socket.TCPConnectOptions = {
        address: { address: '127.0.0.1', port: port, family: 1 },
        timeout: 3000
      };
      tcp.connect(opts).then(() => {
        resolve(tcp);
      }).catch((err: BusinessError) => {
        try { tcp.close(); } catch (e) {}
        reject(err);
      });
    });
  }

  private async startBridge(): Promise<void> {
    if (this.pageDisposed || this.running || this.starting) return;
    this.starting = true;
    let gen = ++this.generation;
    this.clearReconnect();
    this.status = '正在连接电脑音频桥…';
    try {
      let ok = await this.ensureMicPermission();
      if (!ok) {
        this.starting = false;
        this.status = '需要麦克风权限，授权后自动重试';
        this.scheduleReconnect();
        return;
      }
      if (this.pageDisposed || gen !== this.generation) {
        this.starting = false;
        return;
      }
      let mic = await this.connectSocket(MIC_PORT, true);
      let spk = await this.connectSocket(SPK_PORT, false);
      if (this.pageDisposed || gen !== this.generation) {
        try { mic.close(); } catch (e) {}
        try { spk.close(); } catch (e) {}
        this.starting = false;
        return;
      }
      this.micSocket = mic;
      this.spkSocket = spk;
      await this.initRenderer();
      this.running = true;
      await this.startCapturer();
      this.connected = true;
      this.starting = false;
      this.startWatchdog();
      this.keepScreenOn(true);
      this.status = 'USB 音频桥已连接：麦克风上传中，扬声器播放中';
    } catch (e) {
      this.starting = false;
      let err = e as BusinessError;
      this.stopBridge('等待电脑音频桥（' + (err.code ? err.code : '未连接') + '）');
      this.scheduleReconnect();
    }
  }

  private stopBridge(message: string): void {
    this.generation++;
    this.running = false;
    this.connected = false;
    this.starting = false;
    this.clearReconnect();
    this.clearWatchdog();
    this.speakerQueue = [];
    this.speakerWriting = false;

    let cap = this.capturer;
    this.capturer = undefined;
    if (cap) {
      const capObj = cap as audio.AudioCapturer;
      try {
        capObj.stop().then(() => capObj.release().catch((e: BusinessError) => {})).catch((e: BusinessError) => {});
      } catch (e) {}
    }
    let renderer = this.renderer;
    this.renderer = undefined;
    if (renderer) {
      const rendererObj = renderer as audio.AudioRenderer;
      try {
        rendererObj.stop().then(() => rendererObj.release().catch((e: BusinessError) => {})).catch((e: BusinessError) => {});
      } catch (e) {}
    }
    let mic = this.micSocket;
    this.micSocket = undefined;
    if (mic) { try { mic.close().catch((e: BusinessError) => {}); } catch (e) {} }
    let spk = this.spkSocket;
    this.spkSocket = undefined;
    if (spk) { try { spk.close().catch((e: BusinessError) => {}); } catch (e) {} }
    this.status = message;
  }

  private handleLinkLost(message: string): void {
    if (this.pageDisposed) return;
    let wasRunning = this.running;
    this.stopBridge(message);
    if (wasRunning) this.scheduleReconnect();
  }

  private openAiAssistant(): void {
    this.stopBridge('已切换到 AI 语音助手');
    this.keepScreenOn(false);
    router.back();
  }

  build() {
    Column({ space: 18 }) {
      Row({ space: 6 }) {
        Button('AI 语音助手').fontSize(15).height(40).layoutWeight(1)
          .linearGradient({ angle: 180, colors: [['#21483F', 0.0], ['#132F29', 0.55], ['#0B211D', 1.0]] }).border({ width: 1, color: '#2B5A4F' }).borderRadius(12).shadow({ radius: 6, color: '#66000000', offsetX: 0, offsetY: 3 }).fontColor('#68ECC4')
          .onClick(() => { this.openAiAssistant(); })
        Button('USB 音响').fontSize(15).height(40).layoutWeight(1)
          .linearGradient({ angle: 180, colors: [['#B2FFE8', 0.0], ['#68ECC4', 0.5], ['#2F9F82', 1.0]] }).border({ width: 1, color: '#DDFFF6' }).borderRadius(12).shadow({ radius: 10, color: '#66000000', offsetX: 0, offsetY: 4 }).fontColor('#0B1816').fontWeight(FontWeight.Bold)
      }.width('100%').height(50).padding(0).margin({ bottom: 2 })

      Text('小逸 USB 音响').fontSize(32).fontColor('#68ECC4').fontWeight(FontWeight.Bold).margin({ top: 12 })
      Text('手机麦克风 → 电脑    |    电脑声音 → 手机扬声器').fontSize(15).fontColor('#829B94')

      Column({ space: 10 }) {
        Text(this.connected ? '已连接' : '未连接').fontSize(26)
          .fontColor(this.connected ? '#68ECC4' : '#F48C6C').fontWeight(FontWeight.Bold)
        Text(this.status).fontSize(16).fontColor('#ECF5F2').textAlign(TextAlign.Center).maxLines(4)
        Text('电脑端运行音频桥并建立 USB 端口转发后自动连接').fontSize(13).fontColor('#829B94')
          .textAlign(TextAlign.Center).margin({ top: 8 })
      }.width('100%').padding(24).backgroundColor('#102622').borderRadius(18)

      Button(this.running ? '停止音频桥' : '启动音频桥').fontSize(22).height(70).width('90%')
        .linearGradient({ angle: 180, colors: this.running ? [['#FFD1B8', 0.0], ['#F48C6C', 0.52], ['#BF5B40', 1.0]] : [['#B2FFE8', 0.0], ['#68ECC4', 0.5], ['#2F9F82', 1.0]] }).border({ width: 1, color: this.running ? '#FFE6D8' : '#DDFFF6' }).borderRadius(30).shadow({ radius: 14, color: '#66000000', offsetX: 0, offsetY: 6 }).fontColor('#0B1816').fontWeight(FontWeight.Bold)
        .onClick(() => {
          if (this.running) {
            this.stopBridge('音频桥已停止');
          } else {
            this.startBridge();
          }
        })

      Text('手机端只负责录音上传和播放回传音频；识别、对话和朗读由电脑端的语音软件完成。').fontSize(14)
        .fontColor('#829B94').textAlign(TextAlign.Center).width('90%').lineHeight(21)

      Blank()
      Text('小逸 USB 音响 · 2.2.15').fontSize(12).fontColor('#5D7872').margin({ bottom: 12 })
    }
    .width('100%').height('100%').padding(20).backgroundColor('#0B1816').alignItems(HorizontalAlign.Center)
  }
}
