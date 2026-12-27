import assert from "node:assert/strict"
import { buildCodebuddyArgs, parseCodebuddyOutput } from "./codebuddy_backend.js"

const args = buildCodebuddyArgs("C:/demo/codebuddy", "你好", {
  model: "deepseek-v4.1-flash",
  effort: "minimal",
  systemPrompt: "简短回答",
})
assert.equal(args[1], "-p")
assert.equal(args[2], "--output-format")
assert.equal(args[3], "json")
assert.ok(args.includes("--tools"))
assert.equal(args[args.indexOf("--tools") + 1], "")
assert.ok(args.includes("--no-session-persistence"))
assert.equal(args[args.indexOf("--model") + 1], "deepseek-v4.1-flash")
assert.equal(args[args.length - 1], "你好")

const okOutput = JSON.stringify([
  { type: "message", role: "assistant", content: [{ type: "output_text", text: "中间文本" }] },
  { type: "result", subtype: "success", is_error: false, result: "WORKBUDDY_OK" },
])
assert.equal(parseCodebuddyOutput(okOutput), "WORKBUDDY_OK")

const fallbackOutput = JSON.stringify([
  { type: "message", role: "assistant", content: [{ type: "output_text", text: "备用回复" }] },
])
assert.equal(parseCodebuddyOutput(fallbackOutput), "备用回复")

assert.throws(
  () => parseCodebuddyOutput(JSON.stringify([{ type: "result", subtype: "error", is_error: true, result: "失败原因" }])),
  /失败原因/
)
assert.throws(() => parseCodebuddyOutput("not json"), /可解析/)

console.log("CODEBUDDY_BACKEND_TESTS_PASS")
