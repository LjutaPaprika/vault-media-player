import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gameKey } from './gameKey'

test('a PC game is its folder, whichever program starts it', () => {
  const key = gameKey('E:\\', 'E:\\games\\pc\\Outer Wilds\\OuterWilds.exe')
  assert.equal(key, 'games/pc/outer wilds')
  assert.equal(gameKey('E:\\', 'E:\\games\\pc\\Outer Wilds\\bin\\x64\\Other.exe'), key)
})

test('the key is the same on any drive letter or OS', () => {
  const key = gameKey('E:\\', 'E:\\games\\pc\\Prey\\Prey.exe')
  assert.equal(gameKey('F:\\', 'F:\\games\\pc\\Prey\\Prey.exe'), key)
  assert.equal(gameKey('/Volumes/VAULT', '/Volumes/VAULT/games/pc/Prey/Prey.exe'), key)
})

test('folders that start alike stay apart', () => {
  assert.notEqual(
    gameKey('E:\\', 'E:\\games\\pc\\Trails\\a.exe'),
    gameKey('E:\\', 'E:\\games\\pc\\Trails 2\\a.exe'))
})

test('a ROM, or a program loose in games/pc, is its own path', () => {
  assert.equal(gameKey('E:\\', 'E:\\games\\roms\\snes\\Chrono Trigger.sfc'), 'games/roms/snes/chrono trigger.sfc')
  assert.equal(gameKey('E:\\', 'E:\\games\\pc\\Loose.exe'), 'games/pc/loose.exe')
})

test('a file outside the library has no key', () => {
  assert.equal(gameKey('E:\\', 'D:\\Games\\Prey\\Prey.exe'), null)
})
