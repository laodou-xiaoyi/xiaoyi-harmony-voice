import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "xiaoyi-registry-test-"))
try {
  fs.copyFileSync(path.join(here, "profiles.json"), path.join(tmp, "profiles.json"))
  fs.writeFileSync(path.join(tmp, "profiles.local.json"), JSON.stringify({
    profiles: [
      { id: "workbuddy", name: "WorkBuddy", channel: "uia", verified: false, match: { exe: ["WorkBuddy-app.exe"], titleContains: ["WorkBuddy"] }, send: true, reply: null, attachments: { image: false, file: false } },
      { id: "local-ai", name: "本地测试", channel: "uia", verified: false, match: { exe: ["local-ai.exe"], titleContains: ["LocalAI"] }, send: true, reply: { strategy: "baseline-diff" }, attachments: { image: false, file: false } }
    ],
    disabled: ["web-kimi"]
  }), "utf8")
  const ps = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
  const r = spawnSync(ps, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(here, "win_injector.ps1"), "-ProfilesPath", path.join(tmp, "profiles.json")], {
    encoding: "utf8",
    env: { ...process.env, XIAOYI_VALIDATE_PROFILES_ONLY: "1" },
    timeout: 30000,
    windowsHide: true,
  })
  assert.equal(r.status, 0, r.stderr || r.stdout)
  const list = JSON.parse(r.stdout.trim())
  const byId = new Map(list.map(p => [p.id, p]))
  assert.equal(byId.has("web-kimi"), false, "本地 disabled 必须生效")
  assert.equal(byId.get("workbuddy").send, true, "本地覆盖必须优先于内置 profile")
  assert.ok(byId.has("local-ai"), "profile.local 追加项必须被注入器读到")
  assert.equal(list.length, 15, "15 内置 - 1 禁用 + 1 新增")
  console.log("INJECTOR_REGISTRY_TESTS_PASS")
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}
