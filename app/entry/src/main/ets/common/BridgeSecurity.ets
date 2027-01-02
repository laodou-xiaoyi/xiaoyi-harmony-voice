// 默认通过 Wi-Fi 局域网 HTTPS 连接电脑端独立语音桥；USB 音响另走 USB 音频桥。
export const DEFAULT_BRIDGE: string = 'https://192.168.1.45:17891';
export const BRIDGE_CANDIDATES: string[] = ['https://192.168.1.45:17891', 'https://192.168.31.64:17891'];
export const BRIDGE_PORT: number = 17891;
const OCTET: RegExp = /^(0|[1-9]\d{0,2})$/;
export function isPrivateLanIp(ip: string): boolean {
  const p: string[] = ip.split('.');
  if (p.length !== 4 || !p.every((s: string): boolean => OCTET.test(s))) return false;
  const o: number[] = p.map((s: string): number => Number(s));
  if (o[0] > 255 || o[1] > 255 || o[2] > 255 || o[3] > 255) return false;
  return o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168); }
export function isPinnedBridgeUrl(url: string): boolean {
  if (BRIDGE_CANDIDATES.some(v => url.indexOf(v) === 0)) return true;
  const m = /^https:\/\/(\d{1,3}(?:\.\d{1,3}){3}):17891$/.exec(url);
  return !!m && isPrivateLanIp(m[1]);
}
// 生产桥当前自签证书的 SPKI SHA-256，证书更新时必须同步更新。
export const DEFAULT_BRIDGE_PUBLIC_KEY_PIN: string = 'm9xTsOa846pcq3PsWNhvjjlu2a8Ow5XWWPo+T4IMAEY=';
export const DEFAULT_BRIDGE_CA_PEM: string =
  '-----BEGIN CERTIFICATE-----\n' +
  'MIIDbDCCAlSgAwIBAgIUIGYwqB0dU4T+i6/p+Ju4uFNrhYIwDQYJKoZIhvcNAQEL\n' +
  'BQAwHjEcMBoGA1UEAwwTeGlhb3lpLXZvaWNlLWJyaWRnZTAeFw0yNjEyMzEwODE2\n' +
  'NDdaFw0zMTEyMzEwODE2NDdaMB4xHDAaBgNVBAMME3hpYW95aS12b2ljZS1icmlk\n' +
  'Z2UwggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQDPMSt9ata1sXTQviji\n' +
  '0SgjiyRhPDgG0XQLpEGFxdCj5SvKNaYKYu48cYX737Rv/BsOOzlmMguUoN6WCuWW\n' +
  'EUJvMVqsVwQYLDlpxyUfGK4Gj/xgr5/WmP0Sb3thUbypLTNoTSpov0WxxSDqp8G6\n' +
  'cNlQhRgIL3UOVM/kAkXe14fXUzq3em+oqEzumgz3E6xUHp9U/eobjHw/MwRK3sr6\n' +
  '5nLDmuwd74TvYXG6poeufL5Y5c3hY/etfLTk3Uwej1/MMvRY84V9VRcfRZjCNZ1o\n' +
  '6lPfMDSlpLON9Olu5/vCqCzXlRGbftl3BkhZwazk/JhmpM/QstTtB7Hdwz4ARukt\n' +
  'wGIhAgMBAAGjgaEwgZ4wHQYDVR0OBBYEFHp43yVgXZovVB0/xdF4qJnMfKSwMB8G\n' +
  'A1UdIwQYMBaAFHp43yVgXZovVB0/xdF4qJnMfKSwMA8GA1UdEwEB/wQFMAMBAf8w\n' +
  'DgYDVR0PAQH/BAQDAgKkMBMGA1UdJQQMMAoGCCsGAQUFBwMBMCYGA1UdEQQfMB2H\n' +
  'BMCoAS2HBMCoH0CHBH8AAAGCCWxvY2FsaG9zdDANBgkqhkiG9w0BAQsFAAOCAQEA\n' +
  'M4pWZboHquwUWli2cPHgSl0/uAUFRcapsi47llcPjtJudIHyF9KSK5XYRpMoa0n9\n' +
  'rh8hVFzfurVA9lqDvUnV7pbjKvAek8YLB3qJ9DhMc2mpAuHdLtfIKNW5MxzmC5Bl\n' +
  'NpCdLj21t0JO5/ef39dRmR/Yx7pG5Clxxdag77MO+vAYVbso6I0PABsvLo5CSRhK\n' +
  'mF159Z6y88IOyvgT4PUyq3Q798reU+lkIqaBBgsFys361QTjGJNUemUy6/LItS0D\n' +
  'VFlQuWp7c5bsgSDPFm2tFYslzBU5TxpTsYNVLdM0vHZ+C7mLRpLd++diMARsN6F0\n' +
  'T4bkTvo9n6vGGnYa/YcUBg==\n' +
  '-----END CERTIFICATE-----\n';
