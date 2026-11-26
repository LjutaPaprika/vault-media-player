import { test } from 'node:test'
import assert from 'node:assert/strict'
import { absorbPad, createPadState, readPad, TIMING, type PadPress, type PadReading } from './padInput'

/** A pad with these button indices held and the left stick at (x, y). */
function pad(held: number[] = [], x = 0, y = 0): PadReading {
  return { buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: held.includes(i) })), axes: [x, y, 0, 0] }
}

/** Reads `reading` every 16 ms from `from` to `to` (ms) and returns every press. */
function hold(state: ReturnType<typeof createPadState>, reading: PadReading, from: number, to: number): PadPress[] {
  const out: PadPress[] = []
  for (let t = from; t < to; t += 16) out.push(...readPad(state, reading, t))
  return out
}

test('a button held any length of time is one press', () => {
  const s = createPadState()
  assert.deepEqual(hold(s, pad([0]), 0, 3000), ['confirm'])
  assert.deepEqual(hold(s, pad(), 3000, 3100), [])
  assert.deepEqual(hold(s, pad([0]), 3100, 3200), ['confirm'])
})

test('a tapped direction is one step', () => {
  const s = createPadState()
  assert.deepEqual(hold(s, pad([13]), 0, 150), ['down'])
  assert.deepEqual(hold(s, pad(), 150, 300), [])
})

test('a held direction waits, then repeats, then repeats faster', () => {
  const s = createPadState()
  const times: number[] = []
  for (let t = 0; t < 2000; t += 4) if (readPad(s, pad([15]), t).length) times.push(t)
  assert.equal(times[0], 0)
  assert.ok(times[1] >= TIMING.delay && times[1] < TIMING.delay + 8, `first repeat at ${times[1]}`)
  const gaps = times.slice(1).map((t, i) => t - times[i])
  assert.ok(gaps.slice(1, TIMING.fastAfter).every((g) => g >= TIMING.interval && g < TIMING.interval + 8), `slow gaps ${gaps}`)
  assert.ok(gaps.slice(TIMING.fastAfter + 1).every((g) => g >= TIMING.fast && g < TIMING.fast + 8), `fast gaps ${gaps}`)
})

test('D-pad and stick pushed the same way together move once', () => {
  const s = createPadState()
  assert.deepEqual(hold(s, pad([13], 0, 0.9), 0, 200), ['down'])
})

test('a stick wobbling around the line is one push', () => {
  const s = createPadState()
  const out: PadPress[] = []
  const ys = [0.55, 0.45, 0.52, 0.35, 0.6, 0.41, 0.58]
  ys.forEach((y, i) => out.push(...readPad(s, pad([], 0, y), i * 16)))
  assert.deepEqual(out, ['down'])
  // Let go properly, then push again: a second step
  out.push(...readPad(s, pad([], 0, 0.1), 200))
  out.push(...readPad(s, pad([], 0, 0.9), 216))
  assert.deepEqual(out, ['down', 'down'])
})

test('the stick moves on one axis at a time, the one pushed further', () => {
  const s = createPadState()
  assert.deepEqual(readPad(s, pad([], 0.7, 0.6), 0), ['right'])
  const s2 = createPadState()
  assert.deepEqual(readPad(s2, pad([], -0.55, -0.8), 0), ['up'])
})

test('turning the stick to a new direction steps at once', () => {
  const s = createPadState()
  assert.deepEqual(readPad(s, pad([], 0, 0.9), 0), ['down'])
  assert.deepEqual(readPad(s, pad([], 0.9, 0.1), 16), ['right'])
})

test('what is held while not listening is not a press afterwards', () => {
  const s = createPadState()
  absorbPad(s, pad([0], 0, 0.9), 0)
  assert.deepEqual(hold(s, pad([0], 0, 0.9), 16, 200), [])
  // ...but a direction still held past the pause repeats, as if it had just been pushed
  assert.deepEqual(hold(s, pad([0], 0, 0.9), 200, 320), ['down'])
})

test('shoulders, triggers and face buttons have their own names', () => {
  const s = createPadState()
  assert.deepEqual(readPad(s, pad([1, 2, 3, 4, 5, 6, 7]), 0), ['back', 'x', 'y', 'lb', 'rb', 'lt', 'rt'])
})
