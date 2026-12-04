import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { controllerMapEnv, getMap, mapKey, setMap } from './controllerMapStore'

const root = process.platform === 'win32' ? 'E:\\' : '/Volumes/VAULT'
const game = join(root, 'games', 'pc', 'Elliot', 'Elliot.exe')

test('maps are keyed by the path on the drive, so any drive letter finds them', () => {
  assert.equal(mapKey(root, game), 'games/pc/elliot/elliot.exe')
  if (process.platform === 'win32') assert.equal(mapKey('F:\\', 'F:\\games\\pc\\Elliot\\Elliot.exe'), 'games/pc/elliot/elliot.exe')
})

test('set, get, env and removal', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vault-maps-'))
  try {
    const file = join(dir, 'controller-maps.json')
    assert.deepEqual(getMap(root, game, file), {}, 'nothing saved yet')
    assert.deepEqual(controllerMapEnv(root, game, file), {})
    const saved = setMap(root, game, { r4: 'b', a: 'a', l5: 'key:F5', x: 'bogus' }, file)
    assert.deepEqual(saved, { r4: 'b', l5: 'key:F5' })
    assert.deepEqual(getMap(root, game, file), saved)
    assert.deepEqual(controllerMapEnv(root, game, file), { VAULT_PAD_MAP: 'l5=key:F5,r4=b' })
    setMap(root, game, {}, file)
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf-8')).maps, {}, 'an empty map leaves no entry')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a damaged file never blocks a launch', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vault-maps-'))
  try {
    const file = join(dir, 'controller-maps.json')
    writeFileSync(file, '{ not json')
    assert.deepEqual(controllerMapEnv(root, game, file), {})
    assert.deepEqual(getMap(root, game, file), {})
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
