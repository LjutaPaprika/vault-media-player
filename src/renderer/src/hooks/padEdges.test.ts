import { test } from 'node:test'
import assert from 'node:assert/strict'
import { absorb, emptyMemory, newPresses, type PadReading } from './padEdges'

/** A pad with the given button indices held and the left stick at (x, y). */
function pad(held: number[] = [], x = 0, y = 0): PadReading {
  return { buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: held.includes(i) })), axes: [x, y, 0, 0] }
}

test('holding A for any length of time is one press', () => {
  const mem = emptyMemory()
  const seen: string[] = []
  // 100 ms polls: a tap, a 1 s hold and a 10 s hold
  for (const polls of [1, 10, 100]) {
    for (let i = 0; i < polls; i++) seen.push(...newPresses(mem, pad([0]), false))
    seen.push(...newPresses(mem, pad(), false))
  }
  assert.deepEqual(seen, ['confirm', 'confirm', 'confirm'])
})

test('the stick held over is one move, and counts again after it comes back', () => {
  const mem = emptyMemory()
  const seen: string[] = []
  for (let i = 0; i < 20; i++) seen.push(...newPresses(mem, pad([], 0, 0.9), false))
  seen.push(...newPresses(mem, pad(), false))
  seen.push(...newPresses(mem, pad([], 0, 0.9), false))
  assert.deepEqual(seen, ['down', 'down'])
})

test('a button held when a screen starts listening is not a press there', () => {
  // the press that opened the screen is still held when it takes over
  const mem = emptyMemory()
  absorb(mem, pad([0]))
  assert.deepEqual(newPresses(mem, pad([0]), false), [])
  assert.deepEqual(newPresses(mem, pad(), false), [])
  assert.deepEqual(newPresses(mem, pad([0]), false), ['confirm'])
})

test('memory left stale while not listening misfires unless absorbed on resume', () => {
  // Listened last while A was up; A is now held (it just handed control here).
  const stale = emptyMemory()
  newPresses(stale, pad(), false)
  assert.deepEqual(newPresses(stale, pad([0]), false), ['confirm'], 'stale memory: the handover press fires again')

  const fresh = emptyMemory()
  newPresses(fresh, pad(), false)
  absorb(fresh, pad([0])) // what useController now does whenever it is re-enabled
  assert.deepEqual(newPresses(fresh, pad([0]), false), [])

  // Listened last while A was down (it opened something); A is pressed again now.
  const swallow = emptyMemory()
  newPresses(swallow, pad([0]), false)
  assert.deepEqual(newPresses(swallow, pad([0]), false), [], 'stale memory: the new press is lost')
  const resumed = emptyMemory()
  newPresses(resumed, pad([0]), false)
  absorb(resumed, pad())
  assert.deepEqual(newPresses(resumed, pad([0]), false), ['confirm'])
})

test('extended buttons only when asked for', () => {
  assert.deepEqual(newPresses(emptyMemory(), pad([3]), false), [])
  assert.deepEqual(newPresses(emptyMemory(), pad([3]), true), ['y'])
})

test('no pad clears the memory', () => {
  const mem = emptyMemory()
  absorb(mem, pad([0], 1, 0))
  absorb(mem, null)
  assert.deepEqual(newPresses(mem, pad([0]), false), ['confirm'])
})
