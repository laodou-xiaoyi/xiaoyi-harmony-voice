const STRONG = new Set(["。", "！", "？", "!", "?"])
const SOFT = new Set(["，", ",", "；", ";", "：", ":"])
const CLOSERS = new Set(["\"", "'", "”", "’", "」", "』", "）", ")", "]", "】"])

function clean(s) {
  return String(s || "").replace(/\s+/g, " ").trim()
}

function splitFinalTail(text) {
  let tail = clean(text)
  if (!tail) return []
  const out = []
  while (tail) {
    if (tail.length <= 180) { out.push(tail); break }
    let cut = 180
    for (let i = 180; i >= 90; i--) if (SOFT.has(tail[i]) || tail[i] === " ") { cut = i + 1; break }
    const head = clean(tail.slice(0, cut)); if (head) out.push(head)
    const next = clean(tail.slice(cut)); if (!next || next === tail) break
    tail = next
  }
  return out
}

export function speechSegments(input, final = false) {
  const s = clean(input)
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
  if (final) out.push(...splitFinalTail(tail))
  return out.filter(Boolean)
}

function speechKey(s) {
  return clean(s).normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "")
}

export function mergeSpeechSegments(existing, input, final = false) {
  const out = Array.isArray(existing) ? existing.filter(Boolean).slice() : []
  const seen = new Set(out.map(speechKey).filter(Boolean))
  for (const seg of speechSegments(input, final)) {
    const key = speechKey(seg)
    if (!key || seen.has(key)) continue
    seen.add(key); out.push(seg)
  }
  return out
}
