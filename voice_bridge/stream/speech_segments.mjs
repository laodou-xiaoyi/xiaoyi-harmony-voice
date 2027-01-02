const STRONG = new Set(["。", "！", "？", "!", "?", "\n"])
const SOFT = new Set(["，", ",", "；", ";", "：", ":"])
const CLOSERS = new Set(["\"", "'", "”", "’", "」", "』", "）", ")", "]", "】"])

function clean(s) {
  return String(s || "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim()
}

function softTail(text, final) {
  const s = String(text || "")
  if (!s) return { head: "", tail: "" }
  const lower = final ? 48 : 24, upper = final ? 180 : 64
  if (s.length <= lower) return final ? { head: s, tail: "" } : { head: "", tail: s }
  if (s.length <= upper) {
    for (let i = s.length - 1; i >= 12; i--) if (SOFT.has(s[i])) return { head: s.slice(0, i + 1), tail: s.slice(i + 1) }
    return final ? { head: s, tail: "" } : { head: "", tail: s }
  }
  let cut = upper
  for (let i = upper; i >= Math.floor(upper / 2); i--) {
    if (SOFT.has(s[i]) || s[i] === " " || s[i] === "\t" || s[i] === "\n") { cut = i + 1; break }
  }
  return { head: s.slice(0, cut), tail: s.slice(cut) }
}

export function speechSegments(input, final = false) {
  const s = String(input || "").replace(/\r\n?/g, "\n").trim()
  if (!s) return []
  const out = []
  let start = 0
  for (let i = 0; i < s.length; i++) {
    if (!STRONG.has(s[i])) continue
    let end = i + 1
    while (end < s.length && (STRONG.has(s[end]) || CLOSERS.has(s[end]))) end++
    const seg = clean(s.slice(start, end))
    if (seg) out.push(seg)
    start = end
    i = end - 1
  }
  let tail = clean(s.slice(start))
  if (!tail) return out
  if (!final) {
    const part = softTail(tail, false)
    if (part.head) out.push(clean(part.head))
    return out.filter(Boolean)
  }
  while (tail) {
    const part = softTail(tail, true)
    const head = clean(part.head)
    if (head) out.push(head)
    if (!part.tail || part.tail === tail) break
    tail = clean(part.tail)
  }
  return out.filter(Boolean)
}

export function mergeSpeechText(prev, next) {
  const a = clean(prev), b = clean(next)
  if (!a) return b
  if (!b || a.endsWith(b)) return a
  if (b.startsWith(a)) return b
  return a + "\n" + b
}
