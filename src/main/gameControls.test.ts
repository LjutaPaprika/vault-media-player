import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseGameControls } from './gameControls'

test('contexts keep known inputs, one use or several, trimmed and capped', () => {
  const c = parseGameControls({ executable: 'x.exe', controls: { source: 'game files', contexts: [
    { name: ' Playing ', a: [' Jump ', 'Midair: double jump', '', 'c', 'd'], lstick: 'Move', r4: 'Paddle', b: '', y: 5, x: 'A'.repeat(80) },
    { name: 'Menus', a: 'Confirm' }
  ] } })
  assert.deepEqual(c, { contexts: [
    { name: 'Playing', actions: { lstick: ['Move'], a: ['Jump', 'Midair: double jump', 'c'], x: ['A'.repeat(48)] } },
    { name: 'Menus', actions: { a: ['Confirm'] } }
  ] })
})

test('a block without contexts is one context; empty contexts are dropped; unnamed ones are numbered', () => {
  assert.deepEqual(parseGameControls({ controls: { a: 'Jump' } }), { contexts: [{ name: 'Controls', actions: { a: ['Jump'] } }] })
  assert.deepEqual(parseGameControls({ controls: { contexts: [{ name: 'Empty' }, { b: 'Back' }] } }),
    { contexts: [{ name: 'Page 2', actions: { b: ['Back'] } }] })
})

test('no controls block, or nothing in it, is null', () => {
  assert.equal(parseGameControls({ executable: 'x.exe' }), null)
  assert.equal(parseGameControls({ controls: { source: 'x' } }), null)
  assert.equal(parseGameControls({ controls: { contexts: [] } }), null)
  assert.equal(parseGameControls(null), null)
})
