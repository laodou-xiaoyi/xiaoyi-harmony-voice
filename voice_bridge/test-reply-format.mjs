import assert from "node:assert/strict"
import { cleanReplyForDisplay } from "./reply_format.js"

const boardReply = `老豆，整板这张也扫完了，没有抓到器件级错误：

- **D5 / D6 / D7**：三颗 TC4420 CPA，缺口和 1 脚圆点朝向一致，跟前面特写对得上
- **U3**：INA181A1（\`18JD\`），圆点贴着白色三角标记，方向正确
- **D7 通道的电阻**：那颗蓝色大功率电阻斜着看丝印容易误读成 \`Rp7\`，转正后确认是 **\`Rg7\`**（栅极电阻，低阻大功率，合理）；旁边小电阻是 \`Rp7\`，色环棕黑黑红金 ≈ 10 kΩ，做栅极下拉也对路
- \`Rp5 / Rp6\` 等空位属于装配进度，不算错

这轮我特意没把斜拍造成的字倒、色环误读当错误报上去——老豆要是还埋了坑，继续放；或者把原理图/ BOM 给我，我从电气连接层面往下核。`

const cleaned = cleanReplyForDisplay(boardReply)
assert.ok(cleaned.includes("• D5 / D6 / D7：三颗 TC4420 CPA"), "列表应转成圆点并保留正文")
assert.ok(cleaned.includes("INA181A1（18JD）"), "行内代码反引号应去掉")
assert.ok(cleaned.includes("Rg7") && cleaned.includes("≈ 10 kΩ"), "粗体和单位内容应保留")
assert.ok(!cleaned.includes("**") && !cleaned.includes("`") && !/^\s*- /m.test(cleaned), "不应残留 Markdown 标记")

const mixed = cleanReplyForDisplay("## 标题\n\n[链接](https://example.com) 和 **粗体**\n\n- 第一项\n- 第二项\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```js\nconst x = 1\n```")
assert.ok(mixed.includes("标题") && mixed.includes("链接") && mixed.includes("粗体"))
assert.ok(mixed.includes("• 第一项") && mixed.includes("• 第二项"))
assert.ok(!mixed.includes("|") && !mixed.includes("```") && !mixed.includes("**"))
assert.ok(mixed.includes("const x = 1"))
assert.equal(cleanReplyForDisplay("  已经干净的回复。  "), "已经干净的回复。")
console.log("REPLY_FORMAT_TESTS_PASS")
