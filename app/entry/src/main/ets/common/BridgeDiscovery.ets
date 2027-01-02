// 门 3：鸿蒙端 UDP 自动发现 + 同一 HTTPS 请求内的 CA/SAN/SPKI/health 校验（与安卓 BridgeDiscovery 行为一致）。
import { connection, http, socket } from '@kit.NetworkKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { DEFAULT_BRIDGE_CA_PEM, DEFAULT_BRIDGE_PUBLIC_KEY_PIN, isPinnedBridgeUrl, isPrivateLanIp } from './BridgeSecurity';
export const COMPANION_KNOWN_IPS: string[] = ['192.168.1.45', '192.168.31.64'];
export const COMPANION_PORT: number = 17891;
export const DISCOVERY_PORT: number = 17892;
export const DISCOVERY_TIMEOUT_MS: number = 2000;
export const MAX_CANDIDATES: number = 8;
export const SPKI_PIN: string = DEFAULT_BRIDGE_PUBLIC_KEY_PIN;
const DISCOVERY_PROTOCOL: string = 'xiaoyi.voice.discovery';
const SERVICE_ID: string = 'xiaoyi-voice-bridge';
const RESPONSE_KEYS: string[] = ['protocol', 'version', 'type', 'service', 'requestId', 'bridgePort', 'addresses'];
const REQUEST_ID_RE: RegExp = /^[A-Za-z0-9_-]{16,64}$/;
export interface CompState { manual: string; saved: string; failures: number; }
export interface CompReply { valid: boolean; ips: string[]; reason: string; }
export interface CompHealth { ok?: boolean; standalone?: boolean; version?: string; profiles?: number; metrics?: Object; }
export interface CompVerify { ok: boolean; reason: string; }
export interface HttpClient { get(url: string, opts: http.HttpRequestOptions): Promise<http.HttpResponse>; }
export function bridgeIpOf(url: string): string {
  if (!isPinnedBridgeUrl(url)) return '';
  const m = /^https:\/\/(\d{1,3}(?:\.\d{1,3}){3}):17891(?:\/|$)/.exec(url);
  return m ? m[1] : ''; }
export function isXiaoyiHealth(p: CompHealth | null): boolean {
  if (!p) return false;
  return p.ok === true && p.standalone === true && typeof p.version === 'string' &&
    (p.version as string).length > 0 && p.profiles === 7 && !!p.metrics && typeof p.metrics === 'object'; }
export function parseCompanionReply(text: string, requestId: string): CompReply {
  const bad = (reason: string): CompReply => ({ valid: false, ips: [], reason: reason });
  if (text.length === 0 || text.length > 512) return bad('size');
  let obj: Record<string, Object> | null = null;
  try {
    const parsed = JSON.parse(text) as Object;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return bad('object');
    obj = parsed as Record<string, Object>;
  } catch (e) {
    return bad('json'); }
  const keys = Object.keys(obj);
  const extra = keys.filter((k: string): boolean => RESPONSE_KEYS.indexOf(k) < 0);
  if (extra.length !== 0 && !(extra.length === 2 && extra.indexOf('clientIp') >= 0 && extra.indexOf('clientPort') >= 0)) return bad('schema');
  if (keys.length !== RESPONSE_KEYS.length && !(keys.length === 7 && extra.length === 0 && keys.indexOf('bridgePort') < 0 && keys.indexOf('addresses') < 0 && typeof obj['clientIp'] === 'string' && typeof obj['clientPort'] === 'number')) return bad('schema');
  if (obj['protocol'] !== DISCOVERY_PROTOCOL || obj['version'] !== 1 || obj['type'] !== 'response' ||
    obj['service'] !== SERVICE_ID) {
    return bad('fields'); }
  const rid = obj['requestId'];
  if (typeof rid !== 'string' || !REQUEST_ID_RE.test(rid) || rid !== requestId) return bad('requestId');
  const port = obj['bridgePort'];
  if (port === undefined) {
    return { valid: true, ips: [obj['clientIp'] as string], reason: '' }; }
  if (typeof port !== 'number' || (port as number) !== COMPANION_PORT) return bad('port');
  const raw = obj['addresses'];
  if (!Array.isArray(raw)) return bad('addresses');
  const arr = raw as Object[];
  if (arr.length > MAX_CANDIDATES) return bad('addresses');
  const ips: string[] = [];
  for (let i = 0; i < arr.length; i++) {
    if (typeof arr[i] === 'string') ips.push(arr[i] as string); }
  return { valid: true, ips: ips.filter((v: string): boolean => isPrivateLanIp(v)).sort((x: string, y: string): number => { const a = x.split('.').map(Number); const b = y.split('.').map(Number); for (let i = 0; i < 4; i++) { if (a[i] !== b[i]) return a[i] - b[i]; } return 0; }).slice(0, MAX_CANDIDATES), reason: '' }; }
export function companionRequestId(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
  const data = cryptoFramework.createRandom().generateRandomSync(24).data as Uint8Array;
  let s = '';
  for (let i = 0; i < data.length; i++) s += alphabet.charAt(data[i] % alphabet.length);
  return s; }
export function pinnedBridgeOptions(url: string, opts: http.HttpRequestOptions): http.HttpRequestOptions {
  if (isPinnedBridgeUrl(url)) {
    opts.caData = DEFAULT_BRIDGE_CA_PEM;
    let pin: http.HttpRequestOptions = { certificatePinning: { publicKeyHash: DEFAULT_BRIDGE_PUBLIC_KEY_PIN, hashAlgorithm: 'SHA-256' } };
    opts.certificatePinning = pin.certificatePinning; }
  return opts; }
export interface DiscoverOpts {
  port?: number;
  timeoutMs?: number;
  cancelled?: () => boolean;
  socketOut?: (s: socket.UDPSocket | undefined) => void; }
export async function companionDiscover(requestId: string, opts: DiscoverOpts): Promise<string[]> {
  const port = opts.port ?? DISCOVERY_PORT;
  const timeoutMs = opts.timeoutMs ?? DISCOVERY_TIMEOUT_MS;
  const out: string[] = [];
  const seen: string[] = [];
  let udp: socket.UDPSocket | undefined = undefined;
  let timer = -1;
  try {
    udp = socket.constructUDPSocketInstance();
    if (opts.socketOut) opts.socketOut(udp);
    let bound = false;
    try { const nh = connection.getDefaultNetSync(); if (nh) await nh.bindSocket(udp); } catch (e) { }
    try { await udp.bind({ address: '0.0.0.0', port: 0, family: 1 }); bound = true; } catch (e) { }
    if (!bound) { try { await udp.close(); } catch (e) {} return out; }
    try { await udp.setExtraOptions({ broadcast: true, reuseAddress: true, socketTimeout: 300 }); } catch (e) { }
    const done = new Promise<void>((resolve: () => void) => {
      timer = setTimeout(() => { resolve(); }, timeoutMs);
    });
    let wake: () => void = () => {};
    const received = new Promise<void>((resolve: () => void) => {
      wake = resolve;
      udp!.on('message', (info: socket.SocketMessageInfo) => {
        if (opts.cancelled && opts.cancelled()) { wake(); return; }
        const bytes = new Uint8Array(info.message as ArrayBuffer);
        let text = '';
        try { text = util.TextDecoder.create('utf-8').decodeToString(bytes); } catch (e) { text = ''; }
        try {
          const parsed = parseCompanionReply(text, requestId);
          if (parsed.valid) {
            const key = parsed.ips.join(',');
            if (seen.indexOf(key) < 0) {
              seen.push(key);
              for (let i = 0; i < parsed.ips.length; i++) {
                if (out.length < MAX_CANDIDATES && out.indexOf(parsed.ips[i]) < 0) out.push(parsed.ips[i]); } } }
        } catch (e) { }
        if (out.length >= MAX_CANDIDATES) wake();
      });
      udp!.on('error', () => { wake(); });
    });
    const body = JSON.stringify({ protocol: DISCOVERY_PROTOCOL, version: 1, type: 'request', service: SERVICE_ID, requestId: requestId });
    // 先向当前子网的广播地址发，再向受限广播发；两者都带 requestId。
    const targets: string[] = ['255.255.255.255'];
    try {
      const cp = connection.getConnectionPropertiesSync(connection.getDefaultNetSync());
      for (let i = 0; i < cp.linkAddresses.length; i++) {
        const la = cp.linkAddresses[i];
        const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(la.address.address);
        if (!m || la.prefixLength < 8 || la.prefixLength > 30) continue;
        const ip = ((Number(m[1]) << 24) | (Number(m[2]) << 16) | (Number(m[3]) << 8) | Number(m[4])) >>> 0;
        const mask = (0xFFFFFFFF << (32 - la.prefixLength)) >>> 0;
        const b = ((ip & mask) | (~mask >>> 0)) >>> 0;
        const s = ((b >>> 24) & 255) + '.' + ((b >>> 16) & 255) + '.' + ((b >>> 8) & 255) + '.' + (b & 255);
        if (s !== '255.255.255.255' && targets.indexOf(s) < 0) targets.push(s); }
    } catch (e) { }
    for (let t = 0; t < targets.length; t++) {
      try {
        await udp.send({ data: body, address: { address: targets[t], port: port, family: 1 } });
      } catch (e) { } }
    await Promise.race([done, received]);
  } catch (e) {
  } finally {
    if (timer >= 0) { clearTimeout(timer); timer = -1; }
    if (udp) {
      try { udp.off('message'); } catch (e) {}
      try { udp.off('error'); } catch (e) {}
      try { await udp.close(); } catch (e) {}
      if (opts.socketOut) opts.socketOut(undefined); } }
  return out; }
export interface VerifyProbe {
  verify?: (ip: string, url: string) => Promise<boolean>;
  client?: HttpClient; }
async function defaultGet(url: string, opts: http.HttpRequestOptions): Promise<http.HttpResponse> {
  const client = http.createHttp();
  try {
    return await client.request(url, opts);
  } finally {
    client.destroy(); } }
// 同一 HTTPS 请求内完成：CA 信任根 + 证书 pin（系统 certificatePinning）+ SAN 含访问 IP + /voice/health 内容。
export async function verifyCompanionHealth(ip: string, probe: VerifyProbe): Promise<CompVerify> {
  if (!isPrivateLanIp(ip)) return { ok: false, reason: 'not_private' };
  if (probe.verify) {
    const ok = await probe.verify(ip, 'https://' + ip + ':' + COMPANION_PORT);
    return { ok: ok, reason: ok ? 'ok' : 'verify' }; }
  const url = 'https://' + ip + ':' + COMPANION_PORT;
  const get = probe.client ? probe.client.get : defaultGet;
  let res: http.HttpResponse | null = null;
  try {
    res = await get(url + '/voice/health', pinnedBridgeOptions(url, {
      method: http.RequestMethod.GET,
      expectDataType: http.HttpDataType.STRING,
      connectTimeout: 2500,
      readTimeout: 2500,
      usingCache: false
    }));
  } catch (e) {
    return { ok: false, reason: 'tls_or_connect' }; }
  if (!res || res.responseCode !== 200) return { ok: false, reason: 'http' };
  // remoteAddress 为 API 24 字段；compatibleSdkVersion 为 22，低版本无此字段时跳过（仍由 CA+SAN pin+health 约束）。
  const extra = res.connectionExtraInfo;
  if (extra && typeof extra.remoteAddress === 'string' && extra.remoteAddress.length > 0 && extra.remoteAddress !== ip) return { ok: false, reason: 'remote_address' };
  let payload: CompHealth | null = null;
  try {
    payload = JSON.parse(res.result as string) as CompHealth;
  } catch (e) {
    return { ok: false, reason: 'health_json' }; }
  if (!isXiaoyiHealth(payload)) return { ok: false, reason: 'health' };
  return { ok: true, reason: 'ok' }; }
export function companionOrder(manual: string, saved: string, known: string[], discovered: string[]): string[] {
  const out: string[] = [];
  const all: string[] = [];
  if (manual && manual.length > 0) all.push(manual);
  if (saved && saved.length > 0) all.push(saved);
  for (let i = 0; i < known.length; i++) all.push(known[i]);
  for (let i = 0; i < discovered.length; i++) all.push(discovered[i]);
  for (let i = 0; i < all.length; i++) {
    if (isPrivateLanIp(all[i]) && out.indexOf(all[i]) < 0 && out.length < MAX_CANDIDATES) out.push(all[i]); }
  return out; }
export function cleanCompanionState(manual: string, saved: string, failures: number): CompState {
  const manualIp = isPrivateLanIp(manual) ? manual : '';
  const savedIp = isPrivateLanIp(saved) ? saved : '';
  const clean = failures < 0 ? 0 : Math.floor(failures);
  return { manual: manualIp, saved: savedIp, failures: clean }; }
export function nextBridgeIp(manual: string, saved: string): string {
  if (manual && manual.length > 0) return manual;
  if (saved && saved.length > 0) return saved;
  return '192.168.1.45'; }