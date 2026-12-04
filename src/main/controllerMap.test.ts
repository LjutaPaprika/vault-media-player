import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanMap, heldInputs, isMappableKey, mapEnvText, outputLabel, outputOf, setInput } from './controllerMap'

test('cleanMap keeps valid pairs and drops defaults, paddle outputs and junk', () => {
  assert.deepEqual(cleanMap({ a: 'b', r4: 'y', l5: 'key:F5', b: 'b', l4: 'none', x: 'r4', zz: 'a', y: 'key:Nope', lb: 5 }), { a: 'b', r4: 'y', l5: 'key:F5' })
  assert.deepEqual(cleanMap(null), {})
  assert.deepEqual(cleanMap('a=b'), {})
  assert.deepEqual(cleanMap({ x: 'none', view: 'guide' }), { x: 'none', view: 'guide' })
})

test('mapEnvText is in panel order and empty for the default map', () => {
  assert.equal(mapEnvText({ r4: 'a', a: 'y', l5: 'key:KeyQ' }), 'a=y,l5=key:KeyQ,r4=a')
  assert.equal(mapEnvText({}), '')
  assert.equal(mapEnvText({ a: 'a', r4: 'none' }), '')
})

test('setInput and outputOf', () => {
  let m = setInput({}, 'r4', 'b')
  assert.equal(outputOf(m, 'r4'), 'b')
  assert.equal(outputOf(m, 'a'), 'a')
  assert.equal(outputOf(m, 'l4'), 'none')
  m = setInput(m, 'r4', 'none')
  assert.deepEqual(m, {}, 'back to the default leaves nothing stored')
})

test('keys the add-on knows', () => {
  for (const k of ['KeyA', 'Digit0', 'F1', 'F24', 'Escape', 'ArrowUp', 'NumpadEnter']) assert.equal(isMappableKey(k), true, k)
  for (const k of ['F25', 'Keya', 'MetaLeft', 'MediaPlayPause', '']) assert.equal(isMappableKey(k), false, k)
  assert.equal(outputLabel('key:KeyQ'), 'Key Q')
  assert.equal(outputLabel('key:Escape'), 'Esc')
  assert.equal(outputLabel('none'), '—')
  assert.equal(outputLabel('lt'), 'LT')
})

test('heldInputs reads the helper state: face buttons by label, paddles, triggers past the threshold', () => {
  const xbox: [number, number, number, number] = [1, 2, 3, 4]
  assert.deepEqual([...heldInputs(1 << 0, [0, 0], xbox)], ['a'])
  assert.deepEqual([...heldInputs(1 << 16, [0, 0], xbox)], ['r4'])
  assert.deepEqual([...heldInputs((1 << 17) | (1 << 19), [0, 0], xbox)].sort(), ['l4', 'l5'])
  assert.deepEqual([...heldInputs(1 << 18, [0, 0], xbox)], ['r5'])
  assert.deepEqual([...heldInputs(0, [3000, 20000], xbox)], ['rt'])
  // Nintendo: south is labelled B
  assert.deepEqual([...heldInputs(1 << 0, [0, 0], [2, 1, 4, 3])], ['b'])
  // labels that don't name four buttons: by position
  assert.deepEqual([...heldInputs(1 << 1, [0, 0], [0, 0, 0, 0])], ['b'])
  // PlayStation
  assert.deepEqual([...heldInputs(1 << 3, [0, 0], [5, 6, 7, 8])], ['y'])
})
