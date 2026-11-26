import { test } from 'node:test'
import assert from 'node:assert/strict'
import { firstInReadingOrder, nearestTo, pickInDirection, type Dir, type Rect } from './spatial'

const R = (left: number, top: number, w: number, h: number): Rect => ({ left, top, right: left + w, bottom: top + h })

/** A poster grid: `n` cards, `cols` across, 155x260 with 20 px gaps. */
function grid(n: number, cols: number): Rect[] {
  return Array.from({ length: n }, (_, i) => R(400 + (i % cols) * 175, 200 + Math.floor(i / cols) * 280, 155, 260))
}

function walk(rects: Rect[], start: number, dirs: Dir[]): number {
  let at = start
  for (const d of dirs) {
    const others = rects.map((r, i) => (i === at ? R(-1e6, -1e6, 0, 0) : r))
    const next = pickInDirection(rects[at], others, d)
    if (next >= 0) at = next
  }
  return at
}

test('a grid moves one card at a time, and down/up keep the column', () => {
  const g = grid(20, 6)
  assert.equal(walk(g, 0, ['right']), 1)
  assert.equal(walk(g, 1, ['down']), 7)
  assert.equal(walk(g, 7, ['up']), 1)
  assert.equal(walk(g, 7, ['left']), 6)
  assert.equal(walk(g, 8, ['down']), 14)
})

test('down from a column the short last row lacks lands on the nearest card of that row', () => {
  const g = grid(20, 6) // rows: 0-5, 6-11, 12-17, 18-19
  assert.equal(walk(g, 15, ['down']), 19)
  assert.equal(walk(g, 12, ['down']), 18)
})

test('nothing that way means staying put (no wrapping)', () => {
  const g = grid(12, 6)
  assert.equal(walk(g, 5, ['right']), 5)
  assert.equal(walk(g, 0, ['up']), 0)
})

test('the sidebar steps one item at a time, and right from it reaches the content', () => {
  const side = Array.from({ length: 14 }, (_, i) => R(0, 180 + i * 58, 344, 52))
  const content = R(400, 250, 1450, 450)
  const all = [...side, content]
  assert.equal(walk(all, 3, ['down']), 4)
  assert.equal(walk(all, 3, ['up']), 2)
  assert.equal(walk(all, 3, ['right']), 14)
})

test('show page: right from Play reaches the episode list, left comes back, Back sits above', () => {
  // Measured from the running app (1920x1200): left column Back, Play, Autoplay; right column season + episodes
  const back = R(410, 120, 70, 34)
  const play = R(407, 971, 446, 86)
  const autoplay = R(415, 1088, 250, 26)
  const season = R(925, 110, 920, 44)
  const eps = Array.from({ length: 7 }, (_, i) => R(945, 195 + i * 135, 890, 120))
  const all = [back, play, autoplay, season, ...eps]
  const ep = (i: number): number => 4 + i
  // Right from Play lands on the episode that lines up with it
  assert.equal(walk(all, 1, ['right']), ep(6))
  assert.equal(walk(all, 1, ['down']), 2)
  assert.equal(walk(all, 1, ['up']), 0)
  // Right from Back lands on the season header beside it
  assert.equal(walk(all, 0, ['right']), 3)
  // Down the episode list, one at a time
  assert.equal(walk(all, ep(0), ['down', 'down']), ep(2))
  // Left from an episode goes to the left column item nearest that height (not the season header above it)
  assert.equal(walk(all, ep(0), ['left']), 0)
  assert.equal(walk(all, ep(6), ['left']), 1)
})

test('a small button drawn inside a card is not "beside" it', () => {
  const card = R(400, 200, 155, 260)
  const corner = R(520, 210, 28, 28)
  const next = R(575, 200, 155, 260)
  assert.equal(pickInDirection(card, [corner, next], 'right'), 1)
  assert.equal(pickInDirection(card, [corner], 'up'), -1)
})

test('lining up beats being slightly closer off to the side', () => {
  const from = R(0, 0, 100, 40)
  const offside = R(130, 60, 100, 40)   // 30 px ahead, 20 px below the row
  const inline = R(200, 0, 100, 40)     // 100 px ahead, same row
  assert.equal(pickInDirection(from, [offside, inline], 'right'), 1)
})

test('reading order and nearest point', () => {
  const rs = [R(500, 100, 50, 20), R(100, 102, 50, 20), R(0, 300, 50, 20)]
  assert.equal(firstInReadingOrder(rs), 1)
  assert.equal(firstInReadingOrder([]), -1)
  assert.equal(nearestTo(0, 310, rs), 2)
})
