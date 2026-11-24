import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emulatorExeName, emulatorOverride } from './emulatorChoice'

test('SNES runs in Mesen on Windows, everything else as before', () => {
  assert.equal(emulatorOverride('snes', 'win32'), 'mesen')
  assert.equal(emulatorOverride('snes', 'darwin'), null, 'the Mac keeps snes9x')
  for (const p of ['n64', 'gamecube', 'wii', 'xbox', 'xbox360', 'ps4', 'gba', 'gb', 'gbc', 'mame', 'nds']) {
    assert.equal(emulatorOverride(p, 'win32'), null, p)
  }
})

test('program names on the drive', () => {
  assert.equal(emulatorExeName('mesen'), 'Mesen')
  assert.equal(emulatorExeName('dolphin'), 'Dolphin')
  assert.equal(emulatorExeName('mgba'), 'mgba')
})
