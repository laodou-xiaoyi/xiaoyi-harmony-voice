// 手机端显示用的纯文本清洗：去掉 Markdown 标记，保留列表和段落结构。
// 手机 App 里仍保留同逻辑的第二层清洗，这里统一做一层，便于自动测试和所有通道复用。
export function cleanReplyForDisplay(input) {
  let s = String(input ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n")
  s = s.replace(/```[a-zA-Z0-9_+-]*\n?/g, "")
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
  s = s.replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
  s = s.replace(/^[ \t]*>[ \t]?/gm, "")
  s = s.replace(/^[ \t]*([-*_][ \t]*){3,}$/gm, "")
  s = s.replace(/\*\*([^*\n]+)\*\*/g, "$1")
  s = s.replace(/__([^_\n]+)__/g, "$1")
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1$2")
  s = s.replace(/`([^`\n]+)`/g, "$1")
  s = s.replace(/^[ \t]*[-*+][ \t]+/gm, "• ")
  s = s.replace(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/gm, "")
  s = s.replace(/\|/g, " ")
  s = s.replace(/[ \t]+\n/g, "\n")
  s = s.replace(/\n{3,}/g, "\n\n")
  return s.trim()
}
