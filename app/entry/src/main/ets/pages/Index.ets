import { BusinessError } from '@kit.BasicServicesKit';
import { router } from '@kit.ArkUI';
import { speechRecognizer, textToSpeech } from '@kit.CoreSpeechKit';
import { abilityAccessCtrl, common } from '@kit.AbilityKit';
import { audio } from '@kit.AudioKit';
import { http, socket } from '@kit.NetworkKit';
import { cameraPicker, camera } from '@kit.CameraKit';
import { fileIo, picker } from '@kit.CoreFileKit';
import { preferences } from '@kit.ArkData';
import { DEFAULT_BRIDGE, BRIDGE_PORT, isPinnedBridgeUrl, isPrivateLanIp, DEFAULT_BRIDGE_PUBLIC_KEY_PIN, DEFAULT_BRIDGE_CA_PEM } from '../common/BridgeSecurity';
import { COMPANION_KNOWN_IPS, bridgeIpOf, companionDiscover, companionRequestId, verifyCompanionHealth, companionOrder } from '../common/BridgeDiscovery';
const PREFS_NAME: string = 'xiaoyi_config';
const REPLY_TIMEOUT_MS: number = 900000;
const PCM_RING_BYTES: number = 4 * 1024 * 1024;
const ASR_MAX_AUDIO_MS: number = 60000;
const ASR_ROTATE_AT_MS: number = 50000;
const PHOTO_DEFAULT_PROMPT: string = '请看这张图片，简短回答。'; const FILE_DEFAULT_PROMPT: string = '请看这个文件，简短回答。';
interface ReplyData { state?: string; text?: string; reply?: string; partial?: string; error?: string; targetName?: string; speechSegments?: string[]; progressAt?: number; }
interface SubmitResp { ok?: boolean; submitted?: boolean; submitReason?: string; target?: string; targetName?: string; chars?: number; error?: string; code?: string; }
interface LiveStartResp { ok?: boolean; live?: boolean; sessionId?: string; target?: string; targetName?: string; error?: string; code?: string; }
interface LiveUpdateResp { ok?: boolean; state?: string; sessionId?: string; chars?: number; error?: string; code?: string; }
interface VocabRow { from: string; to: string; used: number; at: number; }
@Entry
@Component
struct Index {
  @State message: string = 'AI语音助手';
  @State status: string = '正在初始化…';
  @State transcript: string = '';
  @State reply: string = '';
  @State replySpeaker: string = '小逸';
  @State listening: boolean = false;
  @State ready: boolean = false;
  @State phase: string = 'init';
  @State liveSync: boolean = false;
  @State hasPendingPhoto: boolean = false;
  @State hasPendingFile: boolean = false;
  @State bridge: string = DEFAULT_BRIDGE;
  @State token: string = '';
  @State showSettings: boolean = false;
  @State setUrl: string = '';
  @State setToken: string = '';
  @State bridgeNote: string = '';
  private bridgeFailures: number = 0;
  private bridgeBusy: boolean = false;
  private bridgeManual: string = '';
  private bridgeCancelled: boolean = false;
  private udpSocket: socket.UDPSocket | undefined = undefined;
  @State showVocab: boolean = false;
  @State vocabRows: VocabRow[] = [];
  @State newFrom: string = '';
  @State newTo: string = '';
  private ttsEngine: textToSpeech.TextToSpeechEngine | undefined = undefined;
  private asrEngine: speechRecognizer.SpeechRecognitionEngine | undefined = undefined;
  private sessionId: string = '';
  private seq: number = 1;
  private lastResult: string = '';
  private finalizedText: string = '';
  private lastShownText: string = '';
  private capturer: audio.AudioCapturer | undefined = undefined;
  private pcmRing: Uint8Array = new Uint8Array(PCM_RING_BYTES);
  private pcmHead: number = 0;
  private pcmCount: number = 0;
  private feedTimer: number = -1;
  private asrRefreshTimer: number = -1;
  private asrRotateTimer: number = -1;
  private asrRotating: boolean = false;
  private pageDisposed: boolean = false;
  private aiSuspended: boolean = false;
  private chatScroller: Scroller = new Scroller();
  private activeTtsRequestId: string = '';
  private ttsQueue: string[] = []; private ttsSpokenSegments: number = 0; private ttsStreamFinished: boolean = false; private ttsSpeechStopped: boolean = false;
  private sentTranscriptBaseline: string = '';
  private pendingPhoto: ArrayBuffer | null = null; private pendingPhotoFacing: string = 'back'; private pendingFileBuf: ArrayBuffer | null = null; private pendingFileName: string = '';
  private liveSessionId: string = '';
  private liveBusy: boolean = false;
  private livePending: boolean = false;
  private liveFinalPending: boolean = false;
  private liveTimer: number = -1;
  private liveToken: number = 0;
  private liveSentText: string = '';
  aboutToAppear(): void {
    this.pageDisposed = false;
    this.loadConfig();
    this.vocabRows = this.loadVocab();
    this.initAll(); }
  onPageShow(): void {
    if (this.aiSuspended) {
      this.aiSuspended = false;
      if (this.ready && !this.listening && this.phase === 'ready') {
        this.status = this.attachmentReadyStatus() || '已返回 AI 语音助手 · 点一下开始说话'; } }
    if (this.ready) this.probeBridge(); }
  onBackPress(): boolean {
    if (this.showSettings) { this.showSettings = false; return true; }
    if (this.showVocab) { this.showVocab = false; return true; }
    if (this.liveSync) { this.leaveLiveDictation(); return true; }
    if (this.phase === 'speaking') { this.stopSpeaking(); return true; }
    return false; }
  private async openUsbAudioMode(): Promise<void> {
    if (this.aiSuspended) return;
    this.aiSuspended = true;
    await this.endLiveSession(true);
    this.clearAsrRotateTimer();
    this.listening = false;
    if (this.asrRefreshTimer >= 0) {
      clearTimeout(this.asrRefreshTimer);
      this.asrRefreshTimer = -1; }
    this.stopCapture();
    let cancelled = this.sessionId;
    this.sessionId = '';
    if (this.asrEngine && cancelled) {
      try { this.asrEngine.cancel(cancelled); } catch (e) {} }
    if (this.ttsEngine) {
      try { this.ttsEngine.stop(); } catch (e) {} }
    this.activeTtsRequestId = ''; this.ttsQueue = []; this.ttsSpeechStopped = true; this.ttsStreamFinished = true;
    this.phase = 'ready';
    this.status = '正在切换到 USB 音响模式…';
    try {
      await router.pushUrl({ url: 'pages/UsbAudioBridge' });
    } catch (e) {
      this.aiSuspended = false;
      let err = e as BusinessError;
      this.status = '打开 USB 音响失败：' + err.code + ' ' + err.message; } }
  aboutToDisappear(): void {
    this.pageDisposed = true;
    this.bridgeCancelled = true;
    if (this.udpSocket) { try { this.udpSocket.close(); } catch (e) {} this.udpSocket = undefined; }
    this.endLiveSession(true);
    this.clearAsrRotateTimer();
    this.listening = false;
    if (this.asrRefreshTimer >= 0) { clearTimeout(this.asrRefreshTimer); this.asrRefreshTimer = -1; }
    this.stopCapture();
    if (this.asrEngine && this.sessionId) {
      try { this.asrEngine.cancel(this.sessionId); } catch (e) {} }
    if (this.ttsEngine) {
      try { this.ttsEngine.stop(); } catch (e) {}
      try { this.ttsEngine.shutdown(); } catch (e) {} }
    if (this.asrEngine) { try { this.asrEngine.shutdown(); } catch (e) {} }
    this.ttsEngine = undefined; this.ttsQueue = []; this.ttsSpeechStopped = true; this.ttsStreamFinished = true;
    this.asrEngine = undefined; }
  private isAllowedBridgeUrl(url: string): boolean { return url.indexOf('https://') === 0 || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(url); }
  private pref(): preferences.Preferences {
    let ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    return preferences.getPreferencesSync(ctx, { name: PREFS_NAME }); }
  private loadConfig(): void {
    try {
      let p = this.pref();
      let u = p.getSync('bridgeUrl', DEFAULT_BRIDGE) as string;
      let t = p.getSync('bridgeToken', '') as string;
      let wifiMigrated = p.getSync('wifiBridgeMigrated', false) as boolean;
      if (!wifiMigrated) {
        if (u === 'http://127.0.0.1:17891' || u === 'http://127.0.0.1:17890' || u === 'http://192.168.31.64:17890') {
          u = DEFAULT_BRIDGE;
          p.putSync('bridgeUrl', u); }
        p.putSync('wifiBridgeMigrated', true);
        p.flush().then(() => {}).catch((e: BusinessError) => {}); }
      // 仅新版桥设置显式保存的 bridgeManualUrl 算手动（排第一候选）；旧版仅 bridgeUrl 视为普通保存地址，失败后仍允许自动发现替换；全新安装用默认 .45 但不手动。
      let mu = '';
      if (p.hasSync('bridgeManualUrl')) { mu = (p.getSync('bridgeManualUrl', '') as string) || ''; }
      if (mu && this.isAllowedBridgeUrl(mu)) { this.bridgeManual = mu; this.bridge = mu; }
      else {
        this.bridgeManual = '';
        if (u && this.isAllowedBridgeUrl(u)) { this.bridge = u; }
        let saved = ''; try { saved = (p.getSync('lastVerifiedIp', '') as string) || ''; } catch (e) {}
        if (saved && isPrivateLanIp(saved)) { this.bridge = 'https://' + saved + ':' + BRIDGE_PORT; } }
      if (isPinnedBridgeUrl(this.bridge)) { this.bridgeFailures = (p.getSync('bridgeFailures', 0) as number) || 0; }
      if (t) { this.token = t; }
    } catch (e) {} }
  private saveBridgeSettings(): void {
    let url = this.setUrl.trim();
    while (url.endsWith('/')) { url = url.substring(0, url.length - 1); }
    let tok = this.setToken.trim();
    if (!this.isAllowedBridgeUrl(url)) { this.status = '局域网桥必须使用 https://（仅本机回环可临时用 http://）。'; return; }
    if (!tok) { this.status = '口令不能为空。'; return; }
    this.bridge = url; this.token = tok; this.bridgeFailures = 0;
    this.bridgeManual = url;
    try {
      let p = this.pref();
      p.putSync('bridgeUrl', url); p.putSync('bridgeManualUrl', url); p.putSync('bridgeToken', tok); p.putSync('bridgeFailures', 0);
      if (isPinnedBridgeUrl(url)) p.putSync('lastVerifiedIp', bridgeIpOf(url));
      p.flush().then(() => {}).catch((e: BusinessError) => {});
      this.status = '桥设置已保存：' + url; this.showSettings = false;
    } catch (e) { this.status = '保存桥设置失败'; } }
  private loadVocab(): VocabRow[] {
    try {
      let p = this.pref();
      let raw = p.getSync('corrections', '[]') as string;
      let arr = JSON.parse(raw) as VocabRow[];
      let out: VocabRow[] = [];
      for (let i = 0; i < arr.length; i++) {
        let r = arr[i];
        if (r && r.from && r.from.length >= 2 && r.to && r.from !== r.to) {
          out.push({ from: r.from, to: r.to, used: r.used || 0, at: r.at || 0 }); } }
      return out;
    } catch (e) { return []; } }
  private saveVocab(): void {
    try {
      let p = this.pref();
      p.putSync('corrections', JSON.stringify(this.vocabRows));
      p.flush().then(() => {}).catch((e: BusinessError) => {});
    } catch (e) {}
    this.scheduleAsrRefresh(); }
  private escapeRegExp(s: string): string {
    return s.replace(new RegExp('[.*+?^${}()|[\\]\\\\]', 'g'), '\\$&'); }
  private applyCorrections(raw: string): string {
    let out = raw;
    if (!out) return out;
    let rules = this.vocabRows.slice();
    rules.sort((a: VocabRow, b: VocabRow) => b.from.length - a.from.length);
    let unique: VocabRow[] = [];
    for (let i = 0; i < rules.length; i++) {
      let exists = false;
      for (let j = 0; j < unique.length; j++) { if (unique[j].from === rules[i].from) { exists = true; break; } }
      if (!exists && rules[i].from.length >= 2 && rules[i].to) unique.push(rules[i]); }
    if (unique.length === 0) return out;
    let parts: string[] = [];
    for (let i = 0; i < unique.length; i++) parts.push(this.escapeRegExp(unique[i].from));
    let pattern = new RegExp(parts.join('|'), 'g');
    return out.replace(pattern, (m: string): string => {
      for (let i = 0; i < unique.length; i++) { if (unique[i].from === m) return unique[i].to; }
      return m;
    }); }
  private learnCorrections(raw: string, edited: string): void {
    let a = raw.trim(); let b = edited.trim();
    if (!a || !b || a === b) return;
    let p = 0; let m = Math.min(a.length, b.length);
    while (p < m && a.charAt(p) === b.charAt(p)) { p++; }
    let s = 0;
    while (s < a.length - p && s < b.length - p && a.charAt(a.length - 1 - s) === b.charAt(b.length - 1 - s)) { s++; }
    let midA = a.substring(p, a.length - s);
    let midB = b.substring(p, b.length - s);
    if (!midA || !midB || midA === midB) return;
    if (midA.length < 2 || midA.length > 20 || midB.length > 30) return;
    let list = this.vocabRows.slice();
    let hit = -1;
    for (let i = 0; i < list.length; i++) { if (list[i].from === midA) { hit = i; break; } }
    if (hit >= 0) {
      list[hit] = { from: midA, to: midB, used: (list[hit].used || 0) + 1, at: Date.now() };
    } else {
      if (list.length >= 200) {
        list.sort((a: VocabRow, b: VocabRow) => (a.at || 0) - (b.at || 0));
        list.shift(); }
      list.push({ from: midA, to: midB, used: 1, at: Date.now() }); }
    this.vocabRows = list;
    this.saveVocab(); }
  private addVocab(): void {
    let f = this.newFrom.trim(); let t = this.newTo.trim();
    if (f.length < 2) { this.status = '左边至少要 2 个字。'; return; }
    if (!t) { this.status = '右边不能为空。'; return; }
    if (f === t) { this.status = '两边一样，不用记。'; return; }
    if (f.length > 20 || t.length > 30) { this.status = '词条太长，最多左边20字、右边30字。'; return; }
    let list = this.vocabRows.slice();
    let hit = -1;
    for (let i = 0; i < list.length; i++) { if (list[i].from === f) { hit = i; break; } }
    if (hit >= 0) {
      list[hit] = { from: f, to: t, used: (list[hit].used || 0) + 1, at: Date.now() };
    } else {
      if (list.length >= 200) {
        list.sort((a: VocabRow, b: VocabRow) => (a.at || 0) - (b.at || 0));
        list.shift(); }
      list.push({ from: f, to: t, used: 0, at: Date.now() }); }
    this.vocabRows = list;
    this.saveVocab();
    this.newFrom = ''; this.newTo = '';
    this.status = '已加入纠错词库：' + f + ' → ' + t; }
  private removeVocab(idx: number): void {
    let list = this.vocabRows.slice();
    if (idx >= 0 && idx < list.length) {
      let gone = list[idx];
      list.splice(idx, 1);
      this.vocabRows = list;
      this.saveVocab();
      this.status = '已删除：' + gone.from + ' → ' + gone.to; } }
  private clearVocab(): void {
    this.vocabRows = [];
    this.saveVocab();
    this.status = '纠错词库已清空。'; }
  private async initAll(): Promise<void> {
    try {
      await this.initTts();
    } catch (e) {
      this.status = '朗读初始化失败（不影响说话）'; }
    try {
      await this.initAsr();
      this.ready = true;
      this.phase = 'ready';
      this.probeBridge();
      if (this.token) this.status = '就绪 · 点一下开始说话';
      else {
        this.status = '首次使用请填写桥口令';
        this.setUrl = this.bridge;
        this.setToken = '';
        this.showSettings = true; }
    } catch (e) {
      let err = e as BusinessError;
      this.status = '识别初始化失败:' + err.code + ' ' + err.message; } }
  private async initTts(): Promise<void> {
    let extra: Record<string, Object> = { 'style': 'interaction-broadcast', 'locate': 'CN', 'name': 'XiaoyiTts' };
    let p: textToSpeech.CreateEngineParams = { language: 'zh-CN', person: 0, online: 1, extraParams: extra };
    this.ttsEngine = await textToSpeech.createEngine(p);
    let listener: textToSpeech.SpeakListener = {
      onStart: (requestId: string, response: textToSpeech.StartResponse) => {
        if ((this.pageDisposed || this.aiSuspended) || requestId !== this.activeTtsRequestId) return;
        this.phase = 'speaking'; this.status = this.ttsStreamFinished ? '小逸正在说话…' : '小逸正在朗读进度…';
      },
      onComplete: (requestId: string, response: textToSpeech.CompleteResponse) => {
        if ((this.pageDisposed || this.aiSuspended) || requestId !== this.activeTtsRequestId) return;
        if (response.type === 0) { if (this.phase === 'speaking') this.status = this.ttsStreamFinished ? '小逸正在朗读…' : '小逸正在朗读进度…'; return; }
        this.activeTtsRequestId = ''; this.speakNextSpeech();
      },
      onStop: (requestId: string, response: textToSpeech.StopResponse) => {
        if ((this.pageDisposed || this.aiSuspended) || requestId !== this.activeTtsRequestId) return;
        this.activeTtsRequestId = ''; this.ttsQueue = []; this.ttsSpeechStopped = true; this.ttsStreamFinished = true;
        if (this.phase === 'speaking') { this.phase = 'ready'; this.status = '已停止朗读 · 可以继续说话'; }
      },
      onData: (requestId: string, audio: ArrayBuffer, response: textToSpeech.SynthesisResponse) => {},
      onError: (requestId: string, errorCode: number, errorMessage: string) => {
        if ((this.pageDisposed || this.aiSuspended) || requestId !== this.activeTtsRequestId) return;
        this.activeTtsRequestId = ''; this.ttsQueue = []; this.ttsSpeechStopped = true; this.ttsStreamFinished = true;
        if (this.phase === 'speaking') { this.phase = 'ready'; }
        this.status = '朗读出错，点一下继续（' + errorCode + '）'; }
    };
    this.ttsEngine.setListener(listener); }
  private async initAsr(): Promise<void> {
    let extra: Record<string, Object> = {
      'locate': 'CN',
      'recognizerMode': 'long',
      'sysGeneralLexicon': this.asrHotwords()
    };
    let p: speechRecognizer.CreateEngineParams = { language: 'zh-CN', online: 1, extraParams: extra };
    this.asrEngine = await speechRecognizer.createEngine(p);
    let listener: speechRecognizer.RecognitionListener = {
      onStart: (sessionId: string, eventMessage: string) => {
        if (sessionId !== this.sessionId) return;
        this.status = this.liveSync ? '实时听写中 · 边说边写（勿移动电脑光标，不自动发送）' : '我在听，请说…';
      },
      onEvent: (sessionId: string, eventCode: number, eventMessage: string) => {},
      onResult: (sessionId: string, result: speechRecognizer.SpeechRecognitionResult) => {
        if (sessionId !== this.sessionId) return;
        let part = result.result || '';
        if (result.isFinal) {
          if (part) { if (this.finalizedText && part.indexOf(this.finalizedText) === 0) this.finalizedText = part; else this.finalizedText += part; }
          this.transcript = this.finalizedText;
          this.lastResult = this.finalizedText;
        } else {
          this.transcript = (this.finalizedText && part.indexOf(this.finalizedText) === 0) ? part : this.finalizedText + part; }
        if (this.liveSync) this.scheduleLiveSync(false);
      },
      onComplete: (sessionId: string, eventMessage: string) => {
        if ((this.pageDisposed || this.aiSuspended) || sessionId !== this.sessionId) return;
        let rotating = this.asrRotating;
        this.clearAsrRotateTimer();
        this.listening = false;
        this.stopCapture();
        if (this.liveSync) {
          let liveText = (this.transcript || this.lastResult).trim();
          this.transcript = liveText;
          this.finalizedText = liveText;
          this.lastResult = liveText;
          this.lastShownText = liveText;
          if (rotating) {
            this.scheduleLiveSync(false);
            this.startRecognitionSegment(true);
            return; }
          if (liveText) {
            this.phase = 'editing';
            this.status = '正在完成听写并同步到电脑…';
            this.scheduleLiveSync(true);
          } else {
            this.phase = 'ready';
            this.status = '没听清，点一下继续听写。';
            this.liveFinalPending = false;
            this.scheduleLiveSync(false); }
          return; }
        let text = this.fixName(this.applyCorrections((this.transcript || this.lastResult).trim()));
        this.transcript = text;
        this.lastShownText = text;
        if (text) {
          if (this.pendingAttachmentKind()) { this.phase = 'editing'; this.status = '文字已识别，可修改；改好点“发送' + this.pendingAttachmentKind() + ' + 说明”'; }
          else this.sendToBridge(text);
        } else { this.phase = 'ready'; this.status = this.pendingAttachmentKind() ? '没听清，可以再说一次，或点“直接发送”' : '没听清，点一下再说'; }
      },
      onError: (sessionId: string, errorCode: number, errorMessage: string) => {
        if ((this.pageDisposed || this.aiSuspended) || sessionId !== this.sessionId) return;
        this.clearAsrRotateTimer();
        this.listening = false;
        this.stopCapture();
        if (this.liveSync && errorCode === 1002200003) {
          let kept = (this.transcript || this.lastResult).trim();
          this.transcript = kept;
          this.finalizedText = kept;
          this.lastResult = kept;
          this.lastShownText = kept;
          this.scheduleLiveSync(false);
          this.startRecognitionSegment(true);
          return; }
        if (this.liveSync) {
          this.handleLiveAborted('识别出错，已停止同步：' + errorCode + ' ' + errorMessage);
          return; }
        if (errorCode === 1002200003) {
          let kept = this.transcript.trim();
          this.transcript = kept;
          this.phase = kept ? 'editing' : 'ready';
          this.status = kept ? '已达到单段语音上限，文字已保留，请点发送。' : '语音过长已截断，请重新说。';
          return; }
        this.phase = 'ready';
        this.status = '识别出错:' + errorCode + ' ' + errorMessage; }
    };
    this.asrEngine.setListener(listener); }
  private asrHotwords(): string[] {
    let out: string[] = ['小逸'];
    for (let i = 0; i < this.vocabRows.length; i++) {
      let w = (this.vocabRows[i].to || '').trim();
      if (w.length < 2 || w.length > 20) continue;
      let seen = false;
      for (let j = 0; j < out.length; j++) { if (out[j] === w) { seen = true; break; } }
      if (!seen && out.length < 200) out.push(w); }
    return out; }
  private scheduleAsrRefresh(): void {
    if (!this.ready || (this.pageDisposed || this.aiSuspended)) return;
    if (this.asrRefreshTimer >= 0) clearTimeout(this.asrRefreshTimer);
    this.asrRefreshTimer = setTimeout(() => {
      this.asrRefreshTimer = -1;
      this.rebuildAsrEngine();
    }, 120); }
  private async rebuildAsrEngine(): Promise<void> {
    if ((this.pageDisposed || this.aiSuspended) || !this.ready || this.listening || this.phase === 'recognizing') return;
    let old = this.asrEngine;
    this.asrEngine = undefined;
    if (old) { try { old.shutdown(); } catch (e) {} }
    try {
      await this.initAsr();
    } catch (e) { this.status = '热词更新失败，重启应用后恢复'; } }
  private clearAsrRotateTimer(): void {
    if (this.asrRotateTimer >= 0) { clearTimeout(this.asrRotateTimer); this.asrRotateTimer = -1; }
    this.asrRotating = false; }
  private armAsrRotateTimer(): void {
    if (this.asrRotateTimer >= 0) { clearTimeout(this.asrRotateTimer); this.asrRotateTimer = -1; }
    let sid = this.sessionId;
    this.asrRotateTimer = setTimeout(() => {
      this.asrRotateTimer = -1;
      if ((this.pageDisposed || this.aiSuspended) || !this.listening || !this.asrEngine || this.sessionId !== sid) return;
      this.asrRotating = true;
      this.listening = false;
      this.phase = 'recognizing';
      this.stopCapture();
      try { this.asrEngine.finish(sid); }
      catch (e) {
        let err = e as BusinessError;
        this.asrRotating = false;
        if (this.liveSync) this.handleLiveAborted('自动换段失败，已停止同步:' + err.code);
        else { this.phase = 'ready'; this.status = '自动换段失败:' + err.code; } }
    }, ASR_ROTATE_AT_MS); }
  private startRecognitionSegment(resuming: boolean = false): void {
    if (!this.asrEngine) { this.status = '识别引擎还没准备好'; return; }
    this.clearAsrRotateTimer();
    this.sessionId = 'xy' + Date.now();
    this.listening = true;
    this.phase = 'listening';
    this.status = this.liveSync ? '实时听写中 · 边说边写（勿移动电脑光标，不自动发送）' : (resuming ? '继续听写中…' : '我在听，请说…');
    try {
      let startExtra: Record<string, Object> = { 'maxAudioDuration': ASR_MAX_AUDIO_MS };
      this.asrEngine.startListening({ sessionId: this.sessionId, audioInfo: { audioType: 'pcm', sampleRate: 16000, soundChannel: 1, sampleBit: 16 }, extraParams: startExtra });
      this.pcmHead = 0; this.pcmCount = 0;
      this.startMicFeed();
      this.armAsrRotateTimer();
    } catch (e) {
      let err = e as BusinessError;
      if (this.liveSync) this.handleLiveAborted('开始识别失败，已停止同步:' + err.code);
      else { this.listening = false; this.phase = 'ready'; this.status = '开始识别失败:' + err.code; } } }
  private async ensureMicPermission(): Promise<boolean> {
    try {
      let at = abilityAccessCtrl.createAtManager();
      let ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      let res = await at.requestPermissionsFromUser(ctx, ['ohos.permission.MICROPHONE']);
      return res.authResults.length > 0 && res.authResults[0] === 0;
    } catch (e) { return false; } }
  private async onTalkClick(explicitLive: boolean = false): Promise<void> {
    if (!this.asrEngine) { this.status = '识别引擎还没准备好'; return; }
    if (this.showSettings || this.showVocab) return;
    if (!this.listening && this.phase !== 'ready' && !(this.liveSync && this.phase === 'editing')) { return; }
    if (this.listening) {
      this.clearAsrRotateTimer();
      this.listening = false;
      this.phase = 'recognizing';
      this.stopCapture();
      this.asrEngine.finish(this.sessionId);
      this.status = this.liveSync ? '正在完成听写…' : '正在识别…';
      return; }
    let ok = await this.ensureMicPermission();
    if (!ok) { this.status = '需要麦克风权限'; return; }
    if (this.liveSync) {
      this.finalizedText = this.transcript;
      this.lastResult = this.transcript;
      this.lastShownText = this.transcript;
      this.startRecognitionSegment(true);
      return; }
    if (this.pageDisposed || this.aiSuspended) return;
    this.transcript = ''; this.reply = ''; this.lastResult = ''; this.finalizedText = ''; this.sentTranscriptBaseline = '';
    let mode = 'chat';
    if (explicitLive) {
      this.phase = 'probing';
      this.status = '正在确认电脑输入框…';
      mode = await this.startLiveSession();
      if (mode === 'error') { this.phase = 'ready'; return; }
      if (mode !== 'live') {
        this.liveSync = false;
        this.liveSessionId = '';
        this.phase = 'ready';
        return; }
      if (this.pageDisposed || this.aiSuspended) {
        await this.endLiveSession(true);
        return; }
    } else {
      this.liveSync = false;
      this.liveSessionId = '';
      this.phase = 'ready';
      this.status = '正在准备听…'; }
    this.startRecognitionSegment(false); }
  private startExplicitLiveDictation(): void {
    if (this.phase !== 'ready' || this.liveSync) return;
    this.onTalkClick(true); }
  private editSpeechText(): void {
    if (!this.listening) return;
    this.clearAsrRotateTimer();
    this.listening = false;
    this.stopCapture();
    let cancelled = this.sessionId;
    this.sessionId = '';
    if (this.asrEngine && cancelled) {
      try { this.asrEngine.cancel(cancelled); } catch (e) {} }
    if (this.liveSync) {
      let liveText = this.transcript.trim();
      this.transcript = liveText;
      this.lastShownText = liveText;
      this.phase = 'editing';
      this.status = '已暂停听写 · 点文字改错，改完点“改好了，继续听写”';
      this.scheduleLiveSync(true);
      return; }
    let text = this.fixName(this.applyCorrections(this.transcript.trim()));
    this.transcript = text;
    this.lastShownText = text;
    this.phase = 'editing';
    this.status = '已停下，改好点发送给小逸'; }
  private clearSpeech(): void {
    if (!this.listening && this.phase !== 'editing' && this.phase !== 'ready') return;
    this.clearAsrRotateTimer();
    let wasListening = this.listening;
    this.listening = false;
    this.stopCapture();
    let cancelled = this.sessionId;
    this.sessionId = '';
    if (wasListening && this.asrEngine && cancelled) {
      try { this.asrEngine.cancel(cancelled); } catch (e) {} }
    this.transcript = '';
    this.reply = '';
    this.lastResult = '';
    this.finalizedText = '';
    this.sentTranscriptBaseline = '';
    this.phase = 'ready';
    if (this.liveSync) {
      this.liveFinalPending = false;
      this.status = '已清除，电脑里的同步文字也删了';
      this.scheduleLiveSync(false);
      return; }
    this.status = this.attachmentReadyStatus() || '已清除，重新说吧'; }
  private sendEditedTranscript(): void {
    if (this.liveSync) return;
    if (this.phase !== 'editing' && this.phase !== 'ready') return;
    let text = this.transcript.trim();
    if (this.hasPendingPhoto) { void this.sendPendingPhoto(); return; }
    if (this.hasPendingFile) { void this.sendPendingFile(); return; }
    if (!text) { this.status = '没有可发送的文字，重新说吧'; return; }
    let raw = (this.phase === 'editing' && this.lastShownText && this.lastShownText !== text) ? this.lastShownText : '';
    this.transcript = text;
    this.sendToBridge(text, raw); }
  private hasUnsentTranscript(): boolean {
    let cur = this.transcript.trim();
    return cur.length > 0 && cur !== this.sentTranscriptBaseline; }
  private pendingAttachmentKind(): string { return this.hasPendingPhoto ? '照片' : (this.hasPendingFile ? '文件' : ''); }
  private attachmentReadyStatus(): string { return this.hasPendingPhoto ? '照片已拍好 · 请说或输入你想让小逸看什么，再点发送' : (this.hasPendingFile ? '文件已选好 · 请说或输入你想让小逸看什么，再点发送' : ''); }
  private cancelPendingPhoto(): void {
    this.pendingPhoto = null; this.hasPendingPhoto = false; this.phase = 'ready';
    this.status = this.hasUnsentTranscript() ? '已取消照片，文字还在，可继续改或发送' : '已取消这张照片，没有发送'; }
  private cancelPendingFile(): void {
    this.pendingFileBuf = null; this.hasPendingFile = false; this.phase = 'ready';
    this.status = this.hasUnsentTranscript() ? '已取消文件，文字还在，可继续改或发送' : '已取消这个文件，没有发送'; }
  private canEditTranscript(): boolean {
    return this.phase === 'listening' || this.phase === 'editing' || this.phase === 'ready'; }
  private showClearButton(): boolean {
    if (this.liveSync) return false;
    return this.phase === 'listening' || this.phase === 'editing' || (this.phase === 'ready' && this.hasUnsentTranscript()); }
  private mainButtonText(): string {
    if (this.phase === 'probing') return '正在确认电脑光标框…';
    if (this.liveSync) {
      if (this.phase === 'listening') return '停止听写';
      if (this.phase === 'recognizing') return '正在完成听写…';
      return '改好了，继续听写'; }
    if (this.pendingAttachmentKind() && this.phase === 'listening') return '说完了';
    if (this.pendingAttachmentKind() && (this.phase === 'editing' || (this.phase === 'ready' && this.hasUnsentTranscript()))) return '发送' + this.pendingAttachmentKind() + ' + 说明';
    if (this.pendingAttachmentKind() && this.phase === 'ready') return '点一下，说' + this.pendingAttachmentKind() + '要求';
    if (this.phase === 'listening') return '说完，发送';
    if (this.phase === 'editing' || (this.phase === 'ready' && this.hasUnsentTranscript())) return '发送';
    if (this.phase === 'ready') return '点一下，开始说话';
    if (this.phase === 'speaking') return '停止朗读（点此打断）';
    return '处理中…'; }
  private onMainClick(): void {
    if (this.phase === 'speaking') { this.stopSpeaking(); return; }
    if (this.liveSync) {
      if (this.phase === 'listening' || this.phase === 'editing' || this.phase === 'ready') this.onTalkClick(true);
      return; }
    if (this.phase === 'listening') { this.onTalkClick(false); return; }
    if (this.phase === 'editing' || (this.phase === 'ready' && this.hasUnsentTranscript())) {
      this.sendEditedTranscript();
      return; }
    if (this.phase === 'ready') this.onTalkClick(false); }
  private transcriptDisplay(): string {
    return this.transcript ? ('你：' + this.transcript) : '说的话显示在这里，可修改…'; }
  private replyDisplay(): string {
    return this.reply ? (this.replySpeaker + '：' + this.cleanReplyForDisplay(this.reply)) : 'AI：…'; }
  private cleanReplyForDisplay(input: string): string {
    let s = String(input || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    s = s.replace(/```[a-zA-Z0-9_+-]*\n?/g, '');
    s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
    s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
    s = s.replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '');
    s = s.replace(/^[ \t]*>[ \t]?/gm, '');
    s = s.replace(/^[ \t]*([-*_][ \t]*){3,}$/gm, '');
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '$1');
    s = s.replace(/__([^_\n]+)__/g, '$1');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1$2');
    s = s.replace(/`([^`\n]+)`/g, '$1');
    s = s.replace(/^[ \t]*[-*+][ \t]+/gm, '• ');
    s = s.replace(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/gm, '');
    s = s.replace(/\|/g, ' ');
    s = s.replace(/[ \t]+\n/g, '\n');
    s = s.replace(/\n{3,}/g, '\n\n');
    return s.trim(); }
  private cleanForSpeech(input: string): string {
    let s = String(input || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    s = s.replace(/```[\s\S]*?```/g, '，');
    s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
    s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
    s = s.replace(/https?:\/\/\S+/g, '');
    s = s.replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '');
    s = s.replace(/^[ \t]*>[ \t]?/gm, '');
    s = s.replace(/^[ \t]*[-*+][ \t]+/gm, '');
    s = s.replace(/^[ \t]*•[ \t]+/gm, '');
    s = s.replace(/^[ \t]*([-*_][ \t]*){3,}$/gm, '');
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '$1');
    s = s.replace(/__([^_\n]+)__/g, '$1');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1$2');
    s = s.replace(/`([^`\n]+)`/g, '$1');
    s = s.replace(/[*`#]/g, '');
    s = s.replace(/\|/g, '，');
    s = s.replace(/\n{2,}/g, '。');
    s = s.replace(/\n+/g, '，');
    s = s.replace(/：，/g, '：');
    s = s.replace(/：。/g, '：');
    s = s.replace(/，{2,}/g, '，');
    s = s.replace(/，。/g, '。');
    s = s.replace(/。，/g, '。');
    s = s.replace(/≈/g, '约');
    s = s.replace(/kΩ/gi, '千欧');
    s = s.replace(/MΩ/gi, '兆欧');
    s = s.replace(/Ω/g, '欧');
    s = s.replace(/\s+/g, ' ').trim();
    s = s.replace(/^[，。；：\s]+/, '').replace(/[，；：]+$/, '');
    s = this.normalizeNumbersForTts(s);
    return s; }
  private statusColor(): string {
    let s = this.status;
    if (s.indexOf('失败') >= 0 || s.indexOf('出错') >= 0 || s.indexOf('没写入') >= 0 || s.indexOf('超时') >= 0 ||
      s.indexOf('不能为空') >= 0 || s.indexOf('太大') >= 0 || s.indexOf('不完整') >= 0 || s.indexOf('不是 JPEG') >= 0 ||
      s.indexOf('口令不对') >= 0 || s.indexOf('不支持') >= 0 || s.indexOf('连接中断') >= 0 ||
      s.indexOf('连接异常') >= 0 || s.indexOf('没有听清') >= 0 || s.indexOf('没听清') >= 0 || s.indexOf('没等到') >= 0 ||
      s.indexOf('停止同步') >= 0 || s.indexOf('光标框') >= 0) return '#F48C6C';
    return '#ECF5F2'; }
  private stopCapture(): void {
    if (this.feedTimer >= 0) { clearInterval(this.feedTimer); this.feedTimer = -1; }
    let c = this.capturer; this.capturer = undefined; this.pcmHead = 0; this.pcmCount = 0;
    if (c) {
      let cc: audio.AudioCapturer = c as audio.AudioCapturer;
      cc.stop().then(() => {
        cc.release().catch((e: BusinessError) => {});
      }).catch((e: BusinessError) => {
        cc.release().catch((err: BusinessError) => {});
      }); } }
  private pushPcm(buffer: ArrayBuffer): void {
    let bytes = new Uint8Array(buffer);
    for (let i = 0; i < bytes.length; i++) {
      if (this.pcmCount >= PCM_RING_BYTES) {
        this.pcmHead = (this.pcmHead + 1) % PCM_RING_BYTES;
        this.pcmCount--; }
      let tail = (this.pcmHead + this.pcmCount) % PCM_RING_BYTES;
      this.pcmRing[tail] = bytes[i];
      this.pcmCount++; } }
  private popPcm(size: number): Uint8Array {
    let out = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
      out[i] = this.pcmRing[this.pcmHead];
      this.pcmHead = (this.pcmHead + 1) % PCM_RING_BYTES;
      this.pcmCount--; }
    return out; }
  private async startMicFeed(): Promise<void> {
    try {
      let streamInfo: audio.AudioStreamInfo = { samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_16000, channels: audio.AudioChannel.CHANNEL_1, sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE, encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW };
      let capturerInfo: audio.AudioCapturerInfo = { source: audio.SourceType.SOURCE_TYPE_VOICE_RECOGNITION, capturerFlags: 0 };
      let opts: audio.AudioCapturerOptions = { streamInfo: streamInfo, capturerInfo: capturerInfo };
      let cap = await audio.createAudioCapturer(opts);
      if ((this.pageDisposed || this.aiSuspended) || !this.listening) {
        try { await cap.release(); } catch (e) {}
        return; }
      this.capturer = cap;
      cap.on('readData', (buffer: ArrayBuffer) => {
        if (!(this.pageDisposed || this.aiSuspended) && this.listening) this.pushPcm(buffer);
      });
      await cap.start();
      if ((this.pageDisposed || this.aiSuspended) || !this.listening) {
        this.stopCapture();
        return; }
      this.feedTimer = setInterval(() => {
        if (!this.listening || !this.asrEngine || this.pcmCount < 1280) return;
        let chunk = this.popPcm(1280);
        try { this.asrEngine.writeAudio(this.sessionId, chunk); } catch (e) { console.error('writeAudio failed'); }
      }, 40);
    } catch (e) {
      let err = e as BusinessError;
      this.listening = false;
      this.stopCapture();
      this.phase = 'ready';
      this.status = '麦克风启动失败:' + err.code + ' ' + err.message; } }
  private fixName(t: string): string {
    let s = t;
    let bad: string[] = ['小易', '小叶', '小姨', '小艺', '小译', '晓易', '晓译', '小义', '小意', '小亿', '小毅', '小依'];
    for (let i = 0; i < bad.length; i++) {
      if (s.indexOf(bad[i]) === 0) { s = '小逸' + s.substring(bad[i].length); break; } }
    return s; }
  private sleep(ms: number): Promise<void> {
    return new Promise<void>((resolve) => { setTimeout(resolve, ms); }); }
  private errorFromBody(raw: string, fallback: string): string {
    try {
      let o = JSON.parse(raw) as SubmitResp;
      if (o && o.error) return o.error;
    } catch (e) {}
    return fallback; }
  private errorCodeFromBody(raw: string): string {
    try {
      let o = JSON.parse(raw) as SubmitResp;
      return o.code || '';
    } catch (e) { return ''; } }
  private async startLiveSession(): Promise<string> {
    let client = http.createHttp();
    try {
      let headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Xiaoyi-Token': this.token };
      let opts: http.HttpRequestOptions = this.withTls(this.bridge, {
        method: http.RequestMethod.POST,
        header: headers,
        extraData: JSON.stringify({ explicitLive: true }),
        expectDataType: http.HttpDataType.STRING,
        connectTimeout: 4000,
        readTimeout: 8000
      });
      let res = await client.request(this.bridge + '/voice/live/start', opts);
      if (this.pageDisposed || this.aiSuspended) return 'error';
      let raw = (typeof res.result === 'string') ? (res.result as string) : '';
      let obj: LiveStartResp = { ok: false };
      try { obj = JSON.parse(raw) as LiveStartResp; } catch (e) {}
      if (res.responseCode !== 200 || !obj.ok) {
        let code = obj.code || this.errorCodeFromBody(raw);
        if (code === 'TARGET_NOT_EDITABLE') {
          this.status = '电脑当前没有可写入的光标框，请先点进 WPS、表格、记事本或搜索栏。';
        } else {
          this.status = '确认电脑光标框失败：' + this.errorFromBody(raw, '电脑返回 ' + res.responseCode); }
        this.liveSync = false;
        this.liveSessionId = '';
        return 'error'; }
      if (obj.live !== true) {
        this.liveSync = false;
        this.liveSessionId = '';
        let targetLabel = obj.targetName ? obj.targetName : '电脑当前窗口';
        this.status = '没有进入听写：检测到的是' + targetLabel + '。请先点进 WPS、记事本或表格，再点“实时听写”。';
        return 'error'; }
      this.liveSync = true;
      this.liveSessionId = obj.sessionId || '';
      this.liveSentText = '';
      this.liveBusy = false;
      this.livePending = false;
      this.liveFinalPending = false;
      this.liveToken++;
      if (this.liveTimer >= 0) { clearTimeout(this.liveTimer); this.liveTimer = -1; }
      return 'live';
    } catch (e) {
      let err = e as BusinessError;
      this.status = '连接电脑语音桥失败：' + err.code + ' ' + err.message;
      this.liveSync = false;
      this.liveSessionId = '';
      return 'error';
    } finally {
      client.destroy(); } }
  private scheduleLiveSync(finalNow: boolean): void {
    if (!this.liveSync || !this.liveSessionId || this.pageDisposed || this.aiSuspended) return;
    this.livePending = true;
    if (finalNow) this.liveFinalPending = true;
    if (this.liveBusy) return;
    if (finalNow) {
      if (this.liveTimer >= 0) { clearTimeout(this.liveTimer); this.liveTimer = -1; }
      this.flushLiveSync();
      return; }
    if (this.liveTimer < 0) {
      this.liveTimer = setTimeout(() => {
        this.liveTimer = -1;
        this.flushLiveSync();
      }, 90); } }
  private async flushLiveSync(): Promise<void> {
    if (!this.liveSync || !this.liveSessionId || this.liveBusy) return;
    let text = this.transcript;
    if (text === this.liveSentText && !this.liveFinalPending) { this.livePending = false; return; }
    this.livePending = false;
    this.liveBusy = true;
    let token = this.liveToken;
    let sessionId = this.liveSessionId;
    let client = http.createHttp();
    try {
      let headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Xiaoyi-Token': this.token };
      let body: Record<string, Object> = { 'sessionId': sessionId, 'text': text };
      let opts: http.HttpRequestOptions = this.withTls(this.bridge, {
        method: http.RequestMethod.POST,
        header: headers,
        extraData: JSON.stringify(body),
        expectDataType: http.HttpDataType.STRING,
        connectTimeout: 4000,
        readTimeout: 30000
      });
      let res = await client.request(this.bridge + '/voice/live/update', opts);
      if (!this.liveSync || token !== this.liveToken) return;
      let raw = (typeof res.result === 'string') ? (res.result as string) : '';
      let obj: LiveUpdateResp = { ok: false };
      try { obj = JSON.parse(raw) as LiveUpdateResp; } catch (e) {}
      if (res.responseCode !== 200 || !obj.ok) {
        let code = obj.code || this.errorCodeFromBody(raw);
        if (code === 'SYNC_TARGET_CHANGED') this.handleLiveAborted('电脑光标框变了，已停止同步');
        else if (code === 'SYNC_NOT_STARTED') this.handleLiveAborted('实时同步已失效，已停止同步');
        else if (code === 'text_too_long') this.handleLiveAborted('实时听写内容过长，已停止同步');
        else this.handleLiveAborted('实时写入失败：' + this.errorFromBody(raw, '电脑返回 ' + res.responseCode));
        return; }
      this.liveSentText = text;
      if (this.liveFinalPending && !this.livePending && this.transcript === text) {
        this.liveFinalPending = false;
        this.status = '听写完成 · 已同步到电脑，可继续改字，不自动发送';
      } else if (this.phase !== 'listening' && this.transcript === text && this.status.indexOf('正在完成听写') >= 0) {
        this.status = '已同步到电脑，不会自动发送'; }
    } catch (e) {
      if (this.liveSync && token === this.liveToken && !(this.pageDisposed || this.aiSuspended)) {
        let err = e as BusinessError;
        this.handleLiveAborted('实时同步连接中断，已停止同步（' + err.code + '）'); }
      return;
    } finally {
      client.destroy();
      if (token === this.liveToken) {
        this.liveBusy = false;
        if (this.liveSync && (this.livePending || this.transcript !== this.liveSentText)) {
          if (this.liveTimer < 0) {
            this.liveTimer = setTimeout(() => {
              this.liveTimer = -1;
              this.flushLiveSync();
            }, 20); } } } } }
  private handleLiveAborted(message: string): void {
    this.clearAsrRotateTimer();
    let oldSid = this.liveSessionId;
    if (this.asrEngine && this.sessionId) {
      let sid = this.sessionId;
      this.sessionId = '';
      try { this.asrEngine.cancel(sid); } catch (e) {} }
    this.listening = false;
    this.stopCapture();
    this.sentTranscriptBaseline = this.transcript;
    this.liveToken++;
    if (this.liveTimer >= 0) { clearTimeout(this.liveTimer); this.liveTimer = -1; }
    this.liveSync = false;
    this.liveSessionId = '';
    this.liveBusy = false;
    this.livePending = false;
    this.liveFinalPending = false;
    this.liveSentText = '';
    if (oldSid) {
      let client = http.createHttp();
      let headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Xiaoyi-Token': this.token };
      let body: Record<string, Object> = { 'sessionId': oldSid };
      let opts: http.HttpRequestOptions = this.withTls(this.bridge, {
        method: http.RequestMethod.POST,
        header: headers,
        extraData: JSON.stringify(body),
        expectDataType: http.HttpDataType.STRING,
        connectTimeout: 2500,
        readTimeout: 4000
      });
      client.request(this.bridge + '/voice/live/end', opts)
        .then(() => { client.destroy(); })
        .catch(() => { client.destroy(); }); }
    this.phase = 'ready';
    this.status = message; }
  private async endLiveSession(silent: boolean = true): Promise<void> {
    this.clearAsrRotateTimer();
    let sid = this.liveSessionId;
    if (this.liveSync) this.sentTranscriptBaseline = this.transcript;
    this.liveToken++;
    if (this.liveTimer >= 0) { clearTimeout(this.liveTimer); this.liveTimer = -1; }
    this.liveSync = false;
    this.liveSessionId = '';
    this.liveBusy = false;
    this.livePending = false;
    this.liveFinalPending = false;
    this.liveSentText = '';
    if (!sid) return;
    let client = http.createHttp();
    try {
      let headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Xiaoyi-Token': this.token };
      let body: Record<string, Object> = { 'sessionId': sid };
      let opts: http.HttpRequestOptions = this.withTls(this.bridge, {
        method: http.RequestMethod.POST,
        header: headers,
        extraData: JSON.stringify(body),
        expectDataType: http.HttpDataType.STRING,
        connectTimeout: 2500,
        readTimeout: 4000
      });
      await client.request(this.bridge + '/voice/live/end', opts);
    } catch (e) {
      if (!silent) { let err = e as BusinessError; this.status = '结束同步失败：' + err.code; }
    } finally {
      client.destroy(); } }
  private leaveLiveDictation(): void {
    this.clearAsrRotateTimer();
    let cancelled = this.sessionId;
    this.listening = false;
    this.stopCapture();
    this.sessionId = '';
    if (this.asrEngine && cancelled) {
      try { this.asrEngine.cancel(cancelled); } catch (e) {} }
    this.endLiveSession(true);
    this.transcript = '';
    this.reply = '';
    this.lastResult = '';
    this.finalizedText = '';
    this.sentTranscriptBaseline = '';
    this.lastShownText = '';
    this.phase = 'ready';
    this.status = '已返回 AI 语音助手 · 点一下开始说话'; }
  private withTls(url: string, opts: http.HttpRequestOptions): http.HttpRequestOptions {
    if (isPinnedBridgeUrl(url)) {
      opts.caData = DEFAULT_BRIDGE_CA_PEM;
      let req: http.HttpRequestOptions = { caData: DEFAULT_BRIDGE_CA_PEM, certificatePinning: { publicKeyHash: DEFAULT_BRIDGE_PUBLIC_KEY_PIN, hashAlgorithm: 'SHA-256' } };
      opts.caData = req.caData; opts.certificatePinning = req.certificatePinning; }
    return opts; }
  private saveBridgeState(ip: string): void {
    try {
      let p = this.pref();
      const url = 'https://' + ip + ':' + BRIDGE_PORT;
      p.putSync('bridgeUrl', url); p.putSync('lastVerifiedIp', ip);
      if (p.hasSync('bridgeManualUrl')) { p.putSync('bridgeManualUrl', url); this.bridgeManual = url; }
      p.flush().then(() => {}).catch((e: BusinessError) => {});
    } catch (e) {} }
  private async probeBridge(): Promise<void> {
    if (this.pageDisposed || !isPinnedBridgeUrl(this.bridge)) return;
    let ip = bridgeIpOf(this.bridge);
    if (!ip) return;
    let r = await verifyCompanionHealth(ip, {});
    if (this.pageDisposed) return;
    if (r.ok) { this.bridgeFailures = 0; return; }
    this.onBridgeFailure(); }
  private async onBridgeFailure(): Promise<void> {
    this.bridgeFailures++;
    // 当前地址（含手动/旧保存地址）失败达阈值后仍启动发现；新候选须在同一 HTTPS 请求里通过 CA+SAN+SPKI+health 才允许替换。
    if (this.bridgeFailures < 2 || this.pageDisposed || this.bridgeCancelled || this.bridgeBusy || !isPinnedBridgeUrl(this.bridge)) return;
    this.bridgeBusy = true;
    try {
      this.bridgeNote = '正在局域网内查找电脑端语音桥…';
      let discovered = await companionDiscover(companionRequestId(), { cancelled: (): boolean => this.pageDisposed || this.bridgeCancelled, socketOut: (s: socket.UDPSocket | undefined): void => { this.udpSocket = s; } });
      if (this.pageDisposed || this.bridgeCancelled) return;
      let saved = ''; try { saved = (this.pref().getSync('lastVerifiedIp', '') as string) || ''; } catch (e) {}
      let order: string[] = companionOrder(this.bridgeManual || bridgeIpOf(this.bridge), saved, COMPANION_KNOWN_IPS, discovered);
      let next = '';
      for (let i = 0; i < order.length && !this.pageDisposed && !this.bridgeCancelled; i++) {
        if ((await verifyCompanionHealth(order[i], {})).ok) { next = order[i]; break; } }
      if (!next) { this.bridgeNote = '局域网内没找到可信任的电脑端语音桥'; return; }
      this.bridgeFailures = 0;
      const url = 'https://' + next + ':' + BRIDGE_PORT;
      if (this.bridge !== url) {
        this.bridge = url; this.saveBridgeState(next);
        this.bridgeNote = '原地址不可用，已自动验证并切换到 ' + next + ':' + BRIDGE_PORT;
        this.status = this.bridgeNote;
      } else { this.bridgeNote = '已确认连接到 ' + next + ':' + BRIDGE_PORT; }
    } catch (e) {
    } finally {
      this.bridgeBusy = false; } }
  private async testBridgeSettings(): Promise<void> {
    let url = this.setUrl.trim();
    while (url.endsWith('/')) { url = url.substring(0, url.length - 1); }
    let tok = this.setToken.trim();
    if (!this.isAllowedBridgeUrl(url)) {
      this.status = '局域网桥必须使用 https://。';
      return; }
    if (!tok) { this.status = '请先填写口令再测试。'; return; }
    this.status = '正在测试连接与口令…';
    let client = http.createHttp();
    try {
      let opts = this.withTls(url, {
        method: http.RequestMethod.GET,
        header: { 'X-Xiaoyi-Token': tok },
        connectTimeout: 5000,
        readTimeout: 8000,
        expectDataType: http.HttpDataType.STRING
      });
      let res = await client.request(url + '/voice/targets', opts);
      if (res.responseCode === 200) this.status = '连接成功：地址、证书指纹（HTTPS）和口令均正确。';
      else if (res.responseCode === 401) this.status = '能连到桥，但口令不对。';
      else this.status = '桥返回 HTTP ' + res.responseCode;
    } catch (e) {
      let err = e as BusinessError;
      this.status = '连接失败：' + err.code + ' ' + err.message;
    } finally {
      client.destroy(); } }
  private async pollReply(client: http.HttpRequest, requestId: string, startedAt: number): Promise<void> {
    let enc = encodeURIComponent(requestId);
    let gh: Record<string, string> = { 'X-Xiaoyi-Token': this.token };
    let deadline = startedAt + REPLY_TIMEOUT_MS;
    let lastProgressAt = startedAt;
    let lastWaitNotice = 0;
    let lastPartial = '';
    let sawPartial = false;
    this.resetSpeechStream();
    while (!(this.pageDisposed || this.aiSuspended)) {
      if (Date.now() >= deadline) {
        if (this.phase === 'speaking') this.stopSpeaking();
        this.ttsSpeechStopped = true; this.ttsStreamFinished = true; this.ttsQueue = [];
        this.phase = 'ready';
        this.status = '没等到回复（等待超时）。到电脑上看一眼，不会自动重发。';
        return; }
      try {
        let pollOpts = this.withTls(this.bridge, {
          method: http.RequestMethod.GET,
          header: gh,
          expectDataType: http.HttpDataType.STRING,
          connectTimeout: 5000,
          readTimeout: 10000
        });
        let rr = await client.request(this.bridge + '/voice/dictate/reply?requestId=' + enc, pollOpts);
        if (this.pageDisposed || this.aiSuspended) return;
        let data = JSON.parse(rr.result as string) as ReplyData;
        if (data.targetName) { this.replySpeaker = data.targetName; }
        let pg: number = data.progressAt || 0;
        if (pg > lastProgressAt) { lastProgressAt = pg; deadline = Date.now() + REPLY_TIMEOUT_MS; }
        if (data.state === 'done') {
          this.reply = data.reply || '';
          if (!this.reply) { this.ttsSpeechStopped = true; this.ttsStreamFinished = true; this.ttsQueue = []; this.phase = 'ready'; this.status = '收到了回复，但没有文字，到电脑上看。'; return; }
          if (this.ttsSpeechStopped) { this.phase = 'ready'; this.status = '回复已完成（朗读已停止）。'; return; }
          this.ttsStreamFinished = true;
          if (data.speechSegments && data.speechSegments.length > 0) this.enqueueSpeechSegments(data.speechSegments);
          else if (this.ttsSpokenSegments === 0) { this.ttsQueue.push(this.cleanForSpeech(this.cleanReplyForDisplay(this.reply))); this.speakNextSpeech(); }
          this.phase = 'speaking'; this.status = this.replySpeaker + '说…';
          this.finishSpeechIfDone();
          return; }
        if (data.state === 'error' || data.state === 'timeout') {
          if (this.phase === 'speaking') this.stopSpeaking();
          this.ttsSpeechStopped = true; this.ttsStreamFinished = true; this.ttsQueue = [];
          this.phase = 'ready';
          this.status = '没等到回复：' + (data.error || '读取回复失败');
          return; }
        let partialText = data.partial || (data.state === 'partial' ? data.text : '');
        if (partialText) {
          sawPartial = true;
          if (partialText !== lastPartial) { lastPartial = partialText; deadline = Date.now() + REPLY_TIMEOUT_MS; this.reply = partialText; this.status = this.replySpeaker + '正在回复 · 已收到 ' + partialText.length + ' 字…'; lastWaitNotice = Date.now(); } }
        if (data.speechSegments && data.speechSegments.length > 0) this.enqueueSpeechSegments(data.speechSegments);
        if (!sawPartial && Date.now() - startedAt >= 15000) {
          let now = Date.now();
          if (now - lastWaitNotice >= 5000) {
            lastWaitNotice = now;
            this.status = this.replySpeaker + '正在处理，已等 ' + Math.floor((now - startedAt) / 1000) + ' 秒，有进展会马上朗读…'; } }
      } catch (e) {
        if (!(this.pageDisposed || this.aiSuspended)) {
          this.status = '连接暂时不稳，继续等…';
          this.onBridgeFailure(); } }
      await this.sleep(350); } }
  private async sendToBridge(text: string, learnRaw: string = ''): Promise<void> {
    await this.probeBridge();
    this.phase = 'thinking';
    this.status = '正在发给小逸…';
    this.reply = '';
    this.replySpeaker = 'AI';
    let startedAt = Date.now();
    let requestId = 'q' + startedAt + '-' + (this.seq++);
    let client = http.createHttp();
    try {
      let headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Xiaoyi-Token': this.token };
      let body: Record<string, Object> = { 'text': text, 'requestId': requestId, 'autoSubmit': true, 'requireAiTarget': true };
      let opts: http.HttpRequestOptions = this.withTls(this.bridge, {
        method: http.RequestMethod.POST,
        header: headers,
        extraData: JSON.stringify(body),
        expectDataType: http.HttpDataType.STRING,
        connectTimeout: 5000,
        readTimeout: 15000
      });
      let res: http.HttpResponse;
      try {
        res = await client.request(this.bridge + '/voice/dictate', opts);
      } catch (firstError) {
        if (this.pageDisposed || this.aiSuspended) return;
        this.status = '连接暂时不稳，用同一编号重试…';
        await this.sleep(600);
        res = await client.request(this.bridge + '/voice/dictate', opts); }
      if (this.pageDisposed || this.aiSuspended) return;
      let raw = (typeof res.result === 'string') ? (res.result as string) : '';
      let tries = 0;
      while (res.responseCode === 409 && this.errorCodeFromBody(raw) === 'dictation_busy' && tries < 20 && !(this.pageDisposed || this.aiSuspended)) {
        this.status = '上一条还在处理，稍等…';
        await this.sleep(500);
        if (this.pageDisposed || this.aiSuspended) return;
        res = await client.request(this.bridge + '/voice/dictate', opts);
        raw = (typeof res.result === 'string') ? (res.result as string) : '';
        tries++; }
      if (this.pageDisposed || this.aiSuspended) return;
      if (res.responseCode !== 200) {
        this.phase = 'ready';
        this.status = '没写入：' + this.errorFromBody(raw, '电脑返回 ' + res.responseCode);
        return; }
      this.bridgeFailures = 0;
      let obj = JSON.parse(raw) as SubmitResp;
      if (!obj.ok) {
        this.phase = 'ready';
        this.status = '没写入：' + (obj.error || '电脑没有写入文字');
        return; }
      if (obj.targetName) { this.replySpeaker = obj.targetName; } else { this.replySpeaker = 'AI'; }
      this.sentTranscriptBaseline = text;
      if (learnRaw && learnRaw !== text) this.learnCorrections(learnRaw, text);
      if (obj.submitted) {
        this.status = '已发送到电脑 · 等' + this.replySpeaker + '回复…';
        await this.pollReply(client, requestId, Date.now());
      } else {
        let n = obj.chars || text.length;
        this.phase = 'ready';
        this.status = '已写入电脑 · ' + n + ' 字（未自动发出）。再说下一句，点下面开始说话。'; }
    } catch (e) {
      let err = e as BusinessError;
      this.phase = 'ready';
      this.status = '连接中断，不确定是否写入。先看电脑；不会自动换编号重发（' + err.code + '）';
      this.onBridgeFailure();
    } finally {
      client.destroy(); } }
  private async readUriBuffer(uri: string, maxBytes: number, what: string): Promise<ArrayBuffer> {
    let file = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY);
    try {
      let st = fileIo.statSync(file.fd);
      if (st.size <= 0) throw new Error('内容为空');
      if (st.size > maxBytes) throw new Error(what + '太大，最多 ' + Math.floor(maxBytes / 1024 / 1024) + 'MB');
      let buf = new ArrayBuffer(st.size);
      let readLen = await fileIo.read(file.fd, buf);
      if (readLen !== st.size) throw new Error(what + '读取不完整');
      return buf;
    } finally {
      try { fileIo.closeSync(file); } catch (e) {} } }
  private isJpeg(buf: ArrayBuffer): boolean {
    if (buf.byteLength < 2) return false;
    let u = new Uint8Array(buf);
    return u[0] === 0xFF && u[1] === 0xD8; }
  private async pickFileAndSend(): Promise<void> {
    if (this.phase !== 'ready' || this.liveSync) return;
    try {
      let ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      let opts = new picker.DocumentSelectOptions(); opts.maxSelectNumber = 1;
      let result: string[] = await new picker.DocumentViewPicker(ctx).select(opts);
      if (!result || result.length === 0) { this.status = this.hasPendingFile ? '继续用刚才选好的文件，还没发送' : '没选文件'; return; }
      let uri = result[0];
      let name = uri.split('/').pop() || 'file'; try { name = decodeURIComponent(name); } catch (e) {}
      let buf = await this.readUriBuffer(uri, 60 * 1024 * 1024, '文件');
      let keepDraft = this.hasUnsentTranscript();
      this.pendingFileBuf = buf; this.pendingFileName = name; this.hasPendingFile = true;
      this.pendingPhoto = null; this.hasPendingPhoto = false; this.pendingPhotoFacing = 'back';
      if (!keepDraft) { this.transcript = ''; this.sentTranscriptBaseline = ''; this.lastResult = ''; this.finalizedText = ''; }
      this.reply = ''; this.replySpeaker = 'AI'; this.phase = 'ready';
      this.status = keepDraft && this.transcript.trim() ? '文件已选好 · 可修改说明，改好点“发送文件 + 说明”' : '文件已选好 · 请说或输入你想让小逸看什么，再点发送';
    } catch (e) { let err = e as BusinessError; this.status = '选文件失败:' + err.code + ' ' + err.message; this.phase = 'ready'; } }
  private async takePhoto(facing: string): Promise<void> {
    if (this.phase !== 'ready' || this.liveSync) return;
    try {
      let ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      let profile: cameraPicker.PickerProfile = { cameraPosition: facing === 'front' ? camera.CameraPosition.CAMERA_POSITION_FRONT : camera.CameraPosition.CAMERA_POSITION_BACK };
      let pr = await cameraPicker.pick(ctx, [cameraPicker.PickerMediaType.PHOTO], profile);
      if (pr.resultCode !== 0 || !pr.resultUri) { this.status = this.hasPendingPhoto ? '继续用刚拍好的照片，还没发送' : '拍照取消了'; return; }
      let buf = await this.readUriBuffer(pr.resultUri, 16 * 1024 * 1024, '照片');
      if (!this.isJpeg(buf)) { this.status = '相机返回的不是 JPEG 格式，未发送。'; this.phase = 'ready'; return; }
      let keepDraft = this.hasUnsentTranscript();
      this.pendingPhoto = buf; this.pendingPhotoFacing = facing; this.hasPendingPhoto = true; this.pendingFileBuf = null; this.hasPendingFile = false;
      if (!keepDraft) { this.transcript = ''; this.sentTranscriptBaseline = ''; this.lastResult = ''; this.finalizedText = ''; }
      this.reply = ''; this.replySpeaker = 'AI'; this.phase = 'ready';
      this.status = keepDraft && this.transcript.trim() ? '照片已拍好 · 可修改说明，改好点“发送照片 + 说明”' : '照片已拍好 · 请说或输入你想让小逸看什么，再点发送';
    } catch (e) { let err = e as BusinessError; this.status = '拍照失败:' + err.code + ' ' + err.message; this.phase = 'ready'; } }
  private async sendPendingPhoto(): Promise<void> {
    if (!this.pendingPhoto || (this.phase !== 'ready' && this.phase !== 'editing')) return;
    let rawPrompt = this.transcript.trim() || PHOTO_DEFAULT_PROMPT;
    let prompt = rawPrompt.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 500) || PHOTO_DEFAULT_PROMPT;
    let photo: ArrayBuffer = this.pendingPhoto;
    await this.sendAttachment('/voice/image', photo, 'image/jpeg', prompt, '[拍了一张照片] ' + prompt, '照片发送'); }
  private async sendPendingFile(): Promise<void> {
    if (!this.pendingFileBuf || (this.phase !== 'ready' && this.phase !== 'editing')) return;
    let rawPrompt = this.transcript.trim() || FILE_DEFAULT_PROMPT;
    let prompt = rawPrompt.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 500) || FILE_DEFAULT_PROMPT;
    let buf: ArrayBuffer = this.pendingFileBuf;
    await this.sendAttachment('/voice/file', buf, 'application/octet-stream', prompt, '[文件] ' + this.pendingFileName + ' ' + prompt, '文件发送'); }
  private async sendAttachment(pathBase: string, body: ArrayBuffer, contentType: string, prompt: string, caption: string, failLabel: string): Promise<void> {
    let isImage = pathBase === '/voice/image';
    this.phase = 'thinking'; this.transcript = caption; this.sentTranscriptBaseline = '';
    this.status = '正在发给小逸看' + (isImage ? '照片' : '文件') + '…'; this.reply = ''; this.replySpeaker = 'AI';
    let requestId = (isImage ? 'photo-' : 'file-') + Date.now() + '-' + (this.seq++);
    let client = http.createHttp();
    try {
      let opts: http.HttpRequestOptions = this.withTls(this.bridge, { method: http.RequestMethod.POST, header: { 'Content-Type': contentType, 'X-Xiaoyi-Token': this.token }, extraData: body, expectDataType: http.HttpDataType.STRING, connectTimeout: 10000, readTimeout: 60000 });
      let suffix = isImage ? '&camera=' + this.pendingPhotoFacing : '&filename=' + encodeURIComponent(this.pendingFileName);
      let res = await client.request(this.bridge + pathBase + '?requestId=' + encodeURIComponent(requestId) + suffix + '&prompt=' + encodeURIComponent(prompt), opts);
      if (res.responseCode !== 200) { let raw = (typeof res.result === 'string') ? (res.result as string) : ''; this.phase = 'ready'; this.transcript = prompt; this.sentTranscriptBaseline = ''; this.status = failLabel + '失败：' + this.errorFromBody(raw, '电脑返回 ' + res.responseCode); return; }
      this.pendingPhoto = null; this.hasPendingPhoto = false; this.pendingFileBuf = null; this.hasPendingFile = false;
      this.sentTranscriptBaseline = caption;
      this.status = '已发送到电脑 · 等' + this.replySpeaker + '回复…';
      await this.pollReply(client, requestId, Date.now());
    } catch (e) { let err = e as BusinessError; this.phase = 'ready'; this.transcript = prompt; this.sentTranscriptBaseline = ''; this.status = failLabel + '失败：' + err.code + ' ' + err.message; } finally { client.destroy(); } }
  private digitsToChinese(digits: string): string {
    let map = '零一二三四五六七八九'; let r = '';
    for (let i = 0; i < digits.length; i++) { let c = digits.charAt(i); if (c >= '0' && c <= '9') r += map.charAt(Number(c)); }
    return r; }
  private sectionToChinese(section: number): string {
    let units = ['', '十', '百', '千']; let d = '零一二三四五六七八九'; let n = section; let pos = 0; let pending = false; let sb = '';
    while (n > 0) { let digit = n % 10; if (digit === 0) { if (sb.length > 0) pending = true; } else { if (pending) { sb = '零' + sb; pending = false; } sb = d.charAt(digit) + units[pos] + sb; } n = Math.floor(n / 10); pos++; }
    if (sb.indexOf('一十') === 0) sb = sb.substring(1);
    return sb; }
  private integerToChinese(raw: string): string {
    if (raw.length > 1 && raw.charAt(0) === '0') return this.digitsToChinese(raw);
    let n = Number(raw); if (!isFinite(n)) return this.digitsToChinese(raw); if (n === 0) return '零'; if (n > 9999999999) return this.digitsToChinese(raw);
    let groups: number[] = []; let x = n; while (x > 0) { groups.push(Math.floor(x % 10000)); x = Math.floor(x / 10000); }
    let big = ['', '万', '亿']; let sb = '';
    for (let i = groups.length - 1; i >= 0; i--) {
      let g = groups[i];
      if (g === 0) { if (sb.length > 0 && !sb.endsWith('零')) sb += '零'; continue; }
      if (i < groups.length - 1 && g < 1000 && sb.length > 0 && !sb.endsWith('零')) sb += '零';
      sb += this.sectionToChinese(g);
      if (i < big.length) sb += big[i]; }
    while (sb.endsWith('零')) sb = sb.substring(0, sb.length - 1);
    return sb.length > 0 ? sb : '零'; }
  private numberToChinese(raw: string): string {
    if (raw.indexOf('.') >= 0) { let p = raw.split('.'); return this.integerToChinese(p[0]) + '点' + this.digitsToChinese(p[1]); }
    return this.integerToChinese(raw); }
  private normalizeNumbersForTts(input: string): string {
    let t = input;
    t = t.replace(new RegExp('(\\d+(?:\\.\\d+)?)%', 'g'), (m: string, p1: string) => '百分之' + this.numberToChinese(p1));
    t = t.replace(new RegExp('\\d+(?:\\.\\d+)?', 'g'), (m: string) => this.numberToChinese(m));
    return t; }
  private resetSpeechStream(): void { this.ttsQueue = []; this.ttsSpokenSegments = 0; this.ttsStreamFinished = false; this.ttsSpeechStopped = false; }
  private finishSpeechIfDone(): void {
    if (!this.ttsStreamFinished || this.ttsSpeechStopped || this.activeTtsRequestId || this.ttsQueue.length > 0) return;
    if (this.phase === 'speaking') this.phase = 'ready'; this.status = '说完了 · 可以继续说话'; }
  private enqueueSpeechSegments(segs: string[]): void {
    if (this.ttsSpeechStopped) return;
    while (this.ttsSpokenSegments < segs.length) { let c = this.cleanForSpeech(segs[this.ttsSpokenSegments]); if (c) this.ttsQueue.push(c); this.ttsSpokenSegments++; }
    this.speakNextSpeech(); }
  private speakNextSpeech(): void {
    if (this.ttsSpeechStopped || this.activeTtsRequestId) return;
    if (!this.ttsEngine) { this.ttsSpeechStopped = true; this.ttsQueue = []; this.phase = 'ready'; this.status = '朗读初始化失败（不影响说话）'; return; }
    if (this.ttsQueue.length === 0) { if (!this.ttsStreamFinished && this.phase === 'speaking') this.status = '小逸正在处理，下一句马上来…'; this.finishSpeechIfDone(); return; }
    let spoken = this.cleanForSpeech(this.ttsQueue.shift() as string); if (!spoken) { this.speakNextSpeech(); return; }
    let extra: Record<string, Object> = { 'speed': 1.0, 'volume': 2, 'pitch': 1, 'languageContext': 'zh-CN', 'audioType': 'pcm' };
    let params: textToSpeech.SpeakParams = { requestId: 'tts-' + Date.now() + '-' + (this.seq++), extraParams: extra };
    this.activeTtsRequestId = params.requestId;
    console.info('[XiaoyiVoice] tts speak chars=' + spoken.length + ' queue=' + this.ttsQueue.length);
    try { this.ttsEngine.speak(spoken, params); } catch (e) { this.activeTtsRequestId = ''; this.ttsSpeechStopped = true; this.ttsQueue = []; this.phase = 'ready'; this.status = '朗读启动失败，回复文字仍在手机上。'; } }
  private stopSpeaking(): void {
    if (this.phase !== 'speaking') return;
    this.activeTtsRequestId = ''; this.ttsSpeechStopped = true; this.ttsStreamFinished = true; this.ttsQueue = [];
    if (this.ttsEngine) { try { this.ttsEngine.stop(); } catch (e) {} }
    this.phase = 'ready'; this.status = '已停止朗读 · 可以继续说话'; }
  @Builder
  SettingsPanel() {
    Column({ space: 12 }) {
      Text('桥设置').fontSize(22).fontColor('#74F2CE').fontWeight(FontWeight.Bold)
      Text('填写电脑端语音桥的地址和口令。Wi‑Fi 自动支持 https://192.168.1.45:17891 和 https://192.168.31.64:17891，并选择能连上的地址；连续失败会在局域网内自动发现并校验新地址，校验通过后切换并在主界面提示（手动保存的地址优先尝试，不会被静默覆盖）。局域网 HTTPS 会校验内置证书与公钥指纹。口令只保存本机且不参与系统备份。' + (this.bridgeNote ? '\n' + this.bridgeNote : ''))
        .fontSize(13).fontColor('#7E9C96').width('90%')
      TextInput({ placeholder: 'https://192.168.1.45:17891', text: this.setUrl })
        .fontSize(16).height(50).width('90%').backgroundColor('#102622').fontColor('#ECF5F2').placeholderColor('#5D7872').borderRadius(12)
        .onChange((v: string) => { this.setUrl = v; })
      TextInput({ placeholder: '口令（bridge.txt 第二行）', text: this.setToken })
        .type(InputType.Password)
        .fontSize(16).height(50).width('90%').backgroundColor('#102622').fontColor('#ECF5F2').placeholderColor('#5D7872').borderRadius(12)
        .onChange((v: string) => { this.setToken = v; })
      Text(this.status).fontSize(14).fontColor('#ECF5F2').width('90%')
      Button('测试连接').fontSize(17).height(48).width('90%').linearGradient({ angle: 180, colors: [['#2A5A4F', 0.0], ['#193B34', 0.55], ['#0D2420', 1.0]] }).border({ width: 1, color: '#3B7567' }).borderRadius(14).shadow({ radius: 8, color: '#66000000', offsetX: 0, offsetY: 4 }).fontColor('#C3EFE4')
        .onClick(() => { this.testBridgeSettings(); })
      Row({ space: 10 }) {
        Button('取消').fontSize(18).height(52).layoutWeight(1).linearGradient({ angle: 180, colors: [['#2A5A4F', 0.0], ['#193B34', 0.55], ['#0D2420', 1.0]] }).border({ width: 1, color: '#3B7567' }).borderRadius(14).shadow({ radius: 8, color: '#66000000', offsetX: 0, offsetY: 4 }).fontColor('#C3EFE4')
          .onClick(() => { this.showSettings = false; })
        Button('保存').fontSize(18).height(52).layoutWeight(1).linearGradient({ angle: 180, colors: [['#B2FFE8', 0.0], ['#68ECC4', 0.5], ['#2F9F82', 1.0]] }).border({ width: 1, color: '#DDFFF6' }).borderRadius(14).shadow({ radius: 10, color: '#66000000', offsetX: 0, offsetY: 4 }).fontColor('#04251F')
          .onClick(() => { this.saveBridgeSettings(); })
      }.width('90%')
    }.width('100%').margin({ top: 20 }).alignItems(HorizontalAlign.Center) }
  @Builder
  VocabPanel() {
    Column({ space: 10 }) {
      Row() {
        Button('← 返回 AI 助手').fontSize(15).height(42).width(150).linearGradient({ angle: 180, colors: [['#2A5A4F', 0.0], ['#193B34', 0.55], ['#0D2420', 1.0]] }).border({ width: 1, color: '#3B7567' }).borderRadius(14).shadow({ radius: 8, color: '#66000000', offsetX: 0, offsetY: 4 }).fontColor('#C3EFE4')
          .onClick(() => { this.showVocab = false; })
      }.width('90%').justifyContent(FlexAlign.Start)
      Text('纠错词库（' + this.vocabRows.length + ' 条）').fontSize(22).fontColor('#74F2CE').fontWeight(FontWeight.Bold)
      Text('识别错了 → 点文字改对 → 发送后自动记住；以后说同样的话直接出对的。只存本机。')
        .fontSize(13).fontColor('#7E9C96').width('90%')
      Row({ space: 8 }) {
        TextInput({ placeholder: '识别错的样子（≥2字）', text: this.newFrom }).fontSize(15).height(48).layoutWeight(1)
          .backgroundColor('#102622').fontColor('#ECF5F2').placeholderColor('#5D7872').borderRadius(12)
          .onChange((v: string) => { this.newFrom = v; })
        TextInput({ placeholder: '改成什么', text: this.newTo }).fontSize(15).height(48).layoutWeight(1)
          .backgroundColor('#102622').fontColor('#ECF5F2').placeholderColor('#5D7872').borderRadius(12)
          .onChange((v: string) => { this.newTo = v; })
      }.width('90%')
      Button('新增词条').fontSize(17).height(48).width('90%').linearGradient({ angle: 180, colors: [['#2A5A4F', 0.0], ['#193B34', 0.55], ['#0D2420', 1.0]] }).border({ width: 1, color: '#3B7567' }).borderRadius(14).shadow({ radius: 8, color: '#66000000', offsetX: 0, offsetY: 4 }).fontColor('#C3EFE4')
        .onClick(() => { this.addVocab(); })
      Scroll() {
        Column({ space: 8 }) {
          if (this.vocabRows.length === 0) {
            Text('还没有纠错词条。识别错了就点上面的文字改对，发送后会自动记住。').fontSize(14).fontColor('#7E9C96').width('90%') }
          ForEach(this.vocabRows, (r: VocabRow, idx: number) => {
            Row({ space: 8 }) {
              Text(r.from + '  →  ' + r.to).fontSize(16).fontColor('#ECF5F2').layoutWeight(1)
              Button('删').fontSize(14).height(36).width(56).linearGradient({ angle: 180, colors: [['#8A4852', 0.0], ['#5A2F35', 0.55], ['#39191E', 1.0]] }).border({ width: 1, color: '#A76570' }).borderRadius(10).shadow({ radius: 6, color: '#66000000', offsetX: 0, offsetY: 3 }).fontColor('#FFD9DE')
                .onClick(() => { this.removeVocab(idx); })
            }.width('90%').padding(10).backgroundColor('#102622').borderRadius(12)
          }, (r: VocabRow, idx: number) => r.from + '|' + idx + '|' + r.to)
        }.width('100%').alignItems(HorizontalAlign.Center)
      }.layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Auto)
      Text(this.status).fontSize(13).fontColor('#7E9C96').width('90%')
      Row({ space: 10 }) {
        Button('全部清空').fontSize(17).height(50).layoutWeight(1).linearGradient({ angle: 180, colors: [['#8A4852', 0.0], ['#5A2F35', 0.55], ['#39191E', 1.0]] }).border({ width: 1, color: '#A76570' }).borderRadius(14).shadow({ radius: 8, color: '#66000000', offsetX: 0, offsetY: 4 }).fontColor('#FFD9DE')
          .onClick(() => { this.clearVocab(); })
        Button('关闭').fontSize(17).height(50).layoutWeight(1).linearGradient({ angle: 180, colors: [['#B2FFE8', 0.0], ['#68ECC4', 0.5], ['#2F9F82', 1.0]] }).border({ width: 1, color: '#DDFFF6' }).borderRadius(14).shadow({ radius: 10, color: '#66000000', offsetX: 0, offsetY: 4 }).fontColor('#04251F')
          .onClick(() => { this.showVocab = false; })
      }.width('90%').margin({ bottom: 8 })
    }.width('100%').margin({ top: 16 }).alignItems(HorizontalAlign.Center) }
  build() {
    Column({ space: 0 }) {
      Row({ space: 6 }) {
        Button('AI 语音助手').fontSize(15).height(40).layoutWeight(1)
          .linearGradient({ angle: 180, colors: [['#B2FFE8', 0.0], ['#68ECC4', 0.5], ['#2F9F82', 1.0]] }).border({ width: 1, color: '#DDFFF6' }).borderRadius(12).shadow({ radius: 10, color: '#66000000', offsetX: 0, offsetY: 4 }).fontColor('#0B1816').fontWeight(FontWeight.Bold)
        Button('USB 音响').fontSize(15).height(40).layoutWeight(1)
          .linearGradient({ angle: 180, colors: [['#21483F', 0.0], ['#132F29', 0.55], ['#0B211D', 1.0]] }).border({ width: 1, color: '#2B5A4F' }).borderRadius(12).shadow({ radius: 6, color: '#66000000', offsetX: 0, offsetY: 3 }).fontColor('#68ECC4')
          .onClick(() => { this.openUsbAudioMode(); })
      }.width('100%').height(50).padding(0).margin({ bottom: 12 })
      Text(this.message).fontSize(32).fontColor('#68ECC4').fontWeight(FontWeight.Bold).margin({ top: 0, bottom: 2 })
      Text('AI的眼睛、耳朵、嘴巴都在这儿').fontSize(13).fontColor('#829B94').margin({ bottom: 12 })
      if (this.liveSync) {
        Row() {
          Button('← 返回 AI 助手').fontSize(15).height(42).width(150).linearGradient({ angle: 180, colors: [['#2A5A4F', 0.0], ['#193B34', 0.55], ['#0D2420', 1.0]] }).border({ width: 1, color: '#3B7567' }).borderRadius(14).shadow({ radius: 8, color: '#66000000', offsetX: 0, offsetY: 4 }).fontColor('#C3EFE4')
            .onClick(() => { this.leaveLiveDictation(); })
        }.width('100%').justifyContent(FlexAlign.Start).margin({ bottom: 10 }) }
      if (this.showSettings) {
        this.SettingsPanel()
      } else if (this.showVocab) {
        this.VocabPanel()
      } else {
        Text(this.status).fontSize(15).fontColor(this.statusColor()).textAlign(TextAlign.Center).maxLines(3)
          .width('100%').margin({ top: 12, bottom: 8 })
        if (this.liveSync) {
          Text('点文字可以暂停改错；改完点“改好了，继续听写”，会从修改后的内容后面接着写。')
            .fontSize(13).fontColor('#7E9C96').textAlign(TextAlign.Center).width('100%').margin({ bottom: 8 }) }
        Scroll(this.chatScroller) {
          Column({ space: 10 }) {
            if (this.canEditTranscript()) {
              TextArea({ placeholder: this.liveSync ? '实时听写的文字会显示在这里，可修改…' : (this.hasPendingPhoto ? '照片已拍好，说或输入你想查什么…' : (this.hasPendingFile ? '文件已选好，说或输入你想查什么…' : '说的话显示在这里，可修改…')), text: this.transcript })
                .fontSize(18).fontColor('#ECF5F2').placeholderColor('#829B94').caretColor('#68ECC4')
                .width('100%').constraintSize({ minHeight: 54, maxHeight: 220 }).padding({ left: 16, right: 16, top: 14, bottom: 14 })
                .backgroundColor('#142723').borderRadius(16).border({ width: 1, color: '#294C42' })
                .enabled(this.ready)
                .onChange((value: string) => {
                  if (this.phase === 'ready' || this.phase === 'editing' || this.phase === 'listening') {
                    this.transcript = value;
                    if (this.liveSync) this.scheduleLiveSync(false); }
                })
                .onClick(() => { if (this.listening) this.editSpeechText(); })
            } else {
              Text(this.transcriptDisplay()).fontSize(18).fontColor(this.transcript ? '#ECF5F2' : '#829B94')
                .width('100%').padding({ left: 16, right: 16, top: 14, bottom: 14 })
                .backgroundColor('#142723').borderRadius(16).border({ width: 1, color: '#294C42' }) }
            if (!this.liveSync) {
              if (this.reply && this.reply.length > 140) {
                Text('回复较长，在回复卡片内上下滑动可看全文').fontSize(12).fontColor('#7E9C96').width('100%').padding({ left: 4 }) }
              Text(this.replyDisplay()).fontSize(18).fontColor(this.reply ? '#ECF5F2' : '#829B94')
                .width('100%').padding({ left: 16, right: 16, top: 14, bottom: 14 }).margin({ bottom: 12 })
                .backgroundColor('#142723').borderRadius(16).border({ width: 1, color: '#294C42' }) }
          }.width('100%').alignItems(HorizontalAlign.Start) }
        .layoutWeight(1)
        .width('100%')
        .align(Alignment.Top)
        .scrollBar(BarState.Auto)
        .edgeEffect(EdgeEffect.Spring)
        Row({ space: 8 }) {
          if (this.showClearButton()) {
            Button('清除').fontSize(17).height('100%').width(96).linearGradient({ angle: 180, colors: [['#8A4852', 0.0], ['#5A2F35', 0.55], ['#39191E', 1.0]] }).border({ width: 1, color: '#A76570' }).borderRadius(22).shadow({ radius: 8, color: '#66000000', offsetX: 0, offsetY: 4 }).fontColor('#FFD9DE')
              .enabled(this.ready).onClick(() => { this.clearSpeech(); }) }
          Button(this.mainButtonText()).fontSize(21).height('100%').layoutWeight(1)
            .linearGradient({ angle: 180, colors: (this.phase === 'speaking' || (this.liveSync && this.phase === 'listening')) ? [['#FFD1B8', 0.0], ['#F48C6C', 0.52], ['#BF5B40', 1.0]] : [['#B2FFE8', 0.0], ['#68ECC4', 0.5], ['#2F9F82', 1.0]] }).border({ width: 1, color: (this.phase === 'speaking' || (this.liveSync && this.phase === 'listening')) ? '#FFE6D8' : '#DDFFF6' }).borderRadius(28).shadow({ radius: 14, color: '#66000000', offsetX: 0, offsetY: 6 }).fontColor('#0B1816').fontWeight(FontWeight.Bold)
            .enabled(this.ready && (this.phase === 'ready' || this.phase === 'listening' || this.phase === 'editing' || this.phase === 'speaking'))
            .onClick(() => { this.onMainClick(); })
        }.width('100%').height(78).margin({ top: 4 })
        if (this.phase === 'ready' && !this.liveSync) {
          Row({ space: 10 }) {
            Button(this.hasPendingFile ? '重新选文件' : (this.hasPendingPhoto ? '重拍' : '拍照给AI')).fontSize(15).height(56).layoutWeight(1).padding({ left: 4, right: 4 }).linearGradient({ angle: 180, colors: [['#2A5A4F', 0.0], ['#193B34', 0.55], ['#0D2420', 1.0]] }).border({ width: 1, color: '#3B7567' }).borderRadius(18).shadow({ radius: 8, color: '#66000000', offsetX: 0, offsetY: 4 }).fontColor('#68ECC4')
              .enabled(this.ready).onClick(() => { if (this.hasPendingFile) { void this.pickFileAndSend(); } else { this.takePhoto('back'); } })
            Button(this.hasPendingPhoto || this.hasPendingFile ? '直接发送' : '选文件发给AI').fontSize(14).height(56).layoutWeight(1.05).padding({ left: 3, right: 3 }).linearGradient({ angle: 180, colors: [['#2A5A4F', 0.0], ['#193B34', 0.55], ['#0D2420', 1.0]] }).border({ width: 1, color: '#3B7567' }).borderRadius(18).shadow({ radius: 8, color: '#66000000', offsetX: 0, offsetY: 4 }).fontColor('#68ECC4')
              .enabled(this.ready).onClick(() => { if (this.hasPendingPhoto) { void this.sendPendingPhoto(); } else if (this.hasPendingFile) { void this.sendPendingFile(); } else { this.pickFileAndSend(); } })
            Button(this.hasPendingPhoto ? '取消照片' : (this.hasPendingFile ? '取消文件' : '实时听写')).fontSize(14).height(56).layoutWeight(0.85).padding({ left: 3, right: 3 }).linearGradient({ angle: 180, colors: [['#4B3B30', 0.0], ['#2C251F', 0.55], ['#1B1612', 1.0]] }).border({ width: 1, color: '#6A513F' }).borderRadius(18).shadow({ radius: 8, color: '#66000000', offsetX: 0, offsetY: 4 }).fontColor(this.hasPendingPhoto || this.hasPendingFile ? '#FFD9DE' : '#F4B36A')
              .enabled(this.ready).onClick(() => { if (this.hasPendingPhoto) { this.cancelPendingPhoto(); } else if (this.hasPendingFile) { this.cancelPendingFile(); } else { this.startExplicitLiveDictation(); } })
            Button('词库').fontSize(15).height(56).layoutWeight(0.60).padding({ left: 3, right: 3 }).linearGradient({ angle: 180, colors: [['#2A5A4F', 0.0], ['#193B34', 0.55], ['#0D2420', 1.0]] }).border({ width: 1, color: '#3B7567' }).borderRadius(18).shadow({ radius: 8, color: '#66000000', offsetX: 0, offsetY: 4 }).fontColor('#68ECC4')
              .onClick(() => { this.vocabRows = this.loadVocab(); this.showVocab = true; })
          }.width('100%').margin({ top: 12 }) }
        Text('小逸语音助手 · 鸿蒙版 2.2.16\nAI 语音助手 / USB 音响双模式 · 实时听写\n离线识别 · 文字只在本机与电脑之间\n点这里修改桥设置')
          .fontSize(12).fontColor('#829B94').textAlign(TextAlign.Center).lineHeight(16).margin({ top: 20 })
          .onClick(() => { this.endLiveSession(true); this.setUrl = this.bridge; this.setToken = this.token; this.showSettings = true; }) } }
    .width('100%').height('100%').padding(20).backgroundColor('#0B1816') } }
