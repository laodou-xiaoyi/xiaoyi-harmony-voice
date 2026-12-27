// Generic attachment verification. A new image/file card is accepted only when
// it appears near the verified composer that has keyboard focus in the expected
// window. This prevents avatars, banners or unrelated list items from being
// mistaken for a successfully pasted attachment.

function finiteRect(item) {
  return item && [item.x, item.y, item.w, item.h].every(Number.isFinite)
}

export function composerZone(snapshot) {
  if (!snapshot || snapshot.ok !== true) return null
  const f = snapshot.focused
  if (!f || f.enabled !== true || f.hasKeyboardFocus !== true || f.offscreen === true || !finiteRect(f)) return null
  if (Number.isFinite(snapshot.pid) && Number.isFinite(f.processId) && Number(snapshot.pid) !== Number(f.processId)) return null
  return {
    left: f.x - 160,
    right: f.x + f.w + 160,
    top: f.y - 380,
    bottom: f.y + f.h + 80,
    focus: f,
  }
}

function inZone(item, zone) {
  if (!finiteRect(item) || !zone) return false
  const cx = item.x + item.w / 2
  const cy = item.y + item.h / 2
  return cx >= zone.left && cx <= zone.right && cy >= zone.top && cy <= zone.bottom
}

export function findNewImages(before, after) {
  const zone = composerZone(after)
  const beforeZone = composerZone(before)
  if (!zone || !beforeZone) return []
  const b = Array.isArray(before.images) ? before.images : []
  const br = new Set(b.map(i => i && i.rid).filter(Boolean))
  const bk = new Set(b.map(i => i && (String(i.name || "") + "|" + i.x + "," + i.y + "," + i.w + "," + i.h)))
  return (Array.isArray(after.images) ? after.images : []).filter(i => {
    if (!i || i.offscreen === true || !(i.w >= 16 && i.h >= 16) || !inZone(i, zone)) return false
    if (i.rid && br.has(i.rid)) return false
    if (bk.has(String(i.name || "") + "|" + i.x + "," + i.y + "," + i.w + "," + i.h)) return false
    return true
  })
}

export function findNewFileCards(before, after, expectedName) {
  const want = String(expectedName || "").trim()
  const zone = composerZone(after)
  const beforeZone = composerZone(before)
  if (!want || !zone || !beforeZone) return []
  const b = before || {}
  const baseRids = new Set((Array.isArray(b.entries) ? b.entries : []).map(e => e && e.rid).filter(Boolean))
  const textCards = (Array.isArray(after.entries) ? after.entries : []).filter(e => {
    if (!e || typeof e.name !== "string" || e.offscreen === true || !inZone(e, zone)) return false
    if (!e.name.includes(want)) return false
    if (e.rid && baseRids.has(e.rid)) return false
    return true
  })
  if (textCards.length) return textCards
  const imgBaseRids = new Set((Array.isArray(b.images) ? b.images : []).map(i => i && i.rid).filter(Boolean))
  const imgBaseKeys = new Set((Array.isArray(b.images) ? b.images : []).map(i => i && (String(i.name || "") + "|" + i.x + "," + i.y + "," + i.w + "," + i.h)))
  return (Array.isArray(after.images) ? after.images : []).filter(i => {
    if (!i || i.offscreen === true || !(i.w >= 16 && i.h >= 16) || !inZone(i, zone)) return false
    if (i.rid && imgBaseRids.has(i.rid)) return false
    if (imgBaseKeys.has(String(i.name || "") + "|" + i.x + "," + i.y + "," + i.w + "," + i.h)) return false
    return true
  })
}
