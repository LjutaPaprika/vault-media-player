// Which item a direction leads to, from rectangles alone (no DOM), so it can be tested headless.
//
// A candidate counts only if it lies further that way than where you are: its centre past your leading edge
// AND its far edge past yours. The second rule keeps something drawn on top of the current item (a small
// button in a card's corner) from being "to the right" of it. What lines up wins (see pickInDirection);
// otherwise the nearest, where sideways distance counts three times as much as distance ahead.

export type Dir = 'up' | 'down' | 'left' | 'right'

export interface Rect { left: number; top: number; right: number; bottom: number }

const EPS = 1

/** How far `to` is from `from` going `dir`, lower is better; null if it isn't that way at all. */
export function moveScore(from: Rect, to: Rect, dir: Dir): number | null {
  const fcx = (from.left + from.right) / 2
  const fcy = (from.top + from.bottom) / 2
  const tcx = (to.left + to.right) / 2
  const tcy = (to.top + to.bottom) / 2

  let ahead: boolean
  let gap: number       // empty space between the two, going that way
  let side: number      // empty space between them across the way (0 when they line up at all)
  let offset: number    // distance between centres across the way
  // Its centre must be past our edge, not just past our centre: the season header above the first episode,
  // 5 px further left, is not "left" of it.
  if (dir === 'right' || dir === 'left') {
    ahead = dir === 'right'
      ? tcx > from.right - EPS && to.right > from.right + EPS
      : tcx < from.left + EPS && to.left < from.left - EPS
    gap = Math.max(0, dir === 'right' ? to.left - from.right : from.left - to.right)
    side = Math.max(0, to.top - from.bottom, from.top - to.bottom)
    offset = Math.abs(tcy - fcy)
  } else {
    ahead = dir === 'down'
      ? tcy > from.bottom - EPS && to.bottom > from.bottom + EPS
      : tcy < from.top + EPS && to.top < from.top - EPS
    gap = Math.max(0, dir === 'down' ? to.top - from.bottom : from.top - to.bottom)
    side = Math.max(0, to.left - from.right, from.left - to.right)
    offset = Math.abs(tcx - fcx)
  }
  if (!ahead) return null
  return gap + side * 3 + offset * 0.1
}

const horizontal = (dir: Dir): boolean => dir === 'left' || dir === 'right'

/** Whether `r` overlaps `from` across the way (a "beam" straight ahead of it). */
function inBeam(from: Rect, r: Rect, dir: Dir): boolean {
  return horizontal(dir)
    ? r.bottom > from.top && r.top < from.bottom
    : r.right > from.left && r.left < from.right
}

/**
 * Index of the best candidate going `dir` from `from`, or -1 if nothing lies that way.
 *
 * Anything in the beam (overlapping straight ahead) beats anything outside it, however near; only when nothing
 * lines up does the nearest off to the side win. So pages with columns keep you in the column: Up from the show
 * page's Play button reaches Back, at the top of the same column, not the episode list beside it, and Down in a
 * grid keeps the column. (Android's FocusFinder lets a near item outside the beam win up/down; on the show page
 * that took Up from Play into the episodes.)
 */
export function pickInDirection(from: Rect, candidates: readonly Rect[], dir: Dir): number {
  let best = -1
  let bestTier = 2
  let bestScore = Infinity
  candidates.forEach((r, i) => {
    const s = moveScore(from, r, dir)
    if (s === null) return
    const tier = inBeam(from, r, dir) ? 0 : 1
    if (tier < bestTier || (tier === bestTier && s < bestScore)) { best = i; bestTier = tier; bestScore = s }
  })
  return best
}

/** Index of the first candidate in reading order (top row first, then leftmost), or -1 for none. */
export function firstInReadingOrder(candidates: readonly Rect[]): number {
  let best = -1
  candidates.forEach((r, i) => {
    if (best < 0) { best = i; return }
    const b = candidates[best]
    // Items whose tops are within a few pixels share a row
    if (r.top < b.top - 4 || (Math.abs(r.top - b.top) <= 4 && r.left < b.left)) best = i
  })
  return best
}

/** Index of the candidate whose centre is nearest a point, or -1 for none. */
export function nearestTo(x: number, y: number, candidates: readonly Rect[]): number {
  let best = -1
  let bestD = Infinity
  candidates.forEach((r, i) => {
    const d = Math.hypot((r.left + r.right) / 2 - x, (r.top + r.bottom) / 2 - y)
    if (d < bestD) { best = i; bestD = d }
  })
  return best
}
