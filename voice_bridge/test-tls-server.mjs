import assert from "node:assert/strict"
import fs from "node:fs"
import https from "node:https"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { apply } from "./index.js"

const here = path.dirname(fileURLToPath(import.meta.url))
let cert = process.env.XIAOYI_TEST_CERT || path.join(here, "tls", "bridge-cert.pem")
let key = process.env.XIAOYI_TEST_KEY || path.join(here, "tls", "bridge-key.pem")
let tempDir = ""
if (!fs.existsSync(cert) || !fs.existsSync(key)) {
  const candidates = [
    process.env.OPENSSL_EXE,
    "openssl",
    "C:/Program Files/Git/usr/bin/openssl.exe",
    "C:/Program Files/Git/ucrt64/bin/openssl.exe",
    "/usr/bin/openssl",
  ].filter(Boolean)
  let openssl = ""
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ["version"], { encoding: "utf8", timeout: 5000 })
    if (!probe.error && probe.status === 0) { openssl = candidate; break }
  }
  if (openssl) {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "xiaoyi-tls-test-"))
    cert = path.join(tempDir, "cert.pem")
    key = path.join(tempDir, "key.pem")
    const gen = spawnSync(openssl, [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes",
      "-keyout", key, "-out", cert, "-days", "1",
      "-subj", "/CN=localhost",
      "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1",
    ], { encoding: "utf8", timeout: 15000 })
    if (gen.error || gen.status !== 0 || !fs.existsSync(cert) || !fs.existsSync(key)) {
      try { fs.rmSync(tempDir, { recursive: true, force: true }) } catch {}
      tempDir = ""
      cert = ""; key = ""
    }
  }
}
if (!cert || !key || !fs.existsSync(cert) || !fs.existsSync(key)) {
  console.log("TLS_SERVER_TESTS_SKIPPED (provide XIAOYI_TEST_CERT/XIAOYI_TEST_KEY or install OpenSSL)")
  process.exit(0)
}
const PORT = 17896, TOKEN = "tls-integration-test-token"
const effects = []
const ctx = { on: () => {}, effect: (fn) => { const d = fn(); effects.push(d); return d }, sessionController: { prompt: async () => { throw new Error("unused") } } }
apply(ctx, { port: PORT, host: "127.0.0.1", token: TOKEN, sessionId: "tls-test-session", localStorageDir: "D:/nonexistent-tls-test", tlsCert: cert, tlsKey: key })

function get(pathName, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get({ hostname: "localhost", port: PORT, path: pathName, headers, ca: fs.readFileSync(cert), servername: "localhost", timeout: 3000 }, (res) => {
      const chunks = []
      res.on("data", c => chunks.push(c))
      res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("timeout", () => req.destroy(new Error("timeout")))
    req.on("error", reject)
  })
}

try {
  let health = null
  for (let i = 0; i < 80 && !health; i++) {
    try { health = await get("/voice/health") } catch { await new Promise(r => setTimeout(r, 50)) }
  }
  assert.ok(health, "HTTPS 服务未启动")
  assert.equal(health.status, 200)
  assert.equal(JSON.parse(health.body).active, false)
  const unauth = await get("/voice/targets")
  assert.equal(unauth.status, 401)
  console.log("TLS_SERVER_TESTS_PASS")
} finally {
  for (const d of effects) { try { await d() } catch {} }
  if (tempDir) { try { fs.rmSync(tempDir, { recursive: true, force: true }) } catch {} }
}
