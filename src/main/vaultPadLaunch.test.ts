import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { isVaultPadXInput, vaultPadEnvFor } from './vaultPadLaunch'

const ours = (): Buffer => Buffer.concat([Buffer.from('MZ\x90\x00 binary...'), Buffer.from('Vault Pad XInput (any controller as an Xbox controller)', 'utf16le'), Buffer.alloc(64)])
const theirs = (): Buffer => Buffer.concat([Buffer.from('MZ\x90\x00 binary...'), Buffer.from('Microsoft Common Controller API', 'utf16le')])

test('recognises the library by its version text, not its name', () => {
  assert.equal(isVaultPadXInput(ours()), true)
  assert.equal(isVaultPadXInput(theirs()), false)
  // the marker as plain ASCII (a string in some other program) doesn't count
  assert.equal(isVaultPadXInput(Buffer.from('Vault Pad XInput')), false)
})

test('a program with the library next to it launches with Raw Input off in SDL', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vaultpad-'))
  try {
    const exe = join(dir, 'mGBA.exe')
    writeFileSync(exe, 'MZ')
    assert.deepEqual(vaultPadEnvFor(exe, 'win32'), {}, 'no library: nothing changes')
    writeFileSync(join(dir, 'xinput1_4.dll'), theirs())
    assert.deepEqual(vaultPadEnvFor(exe, 'win32'), {}, "a game's own xinput file: nothing changes")
    writeFileSync(join(dir, 'xinput1_3.dll'), ours())
    assert.deepEqual(vaultPadEnvFor(exe, 'win32'), { SDL_JOYSTICK_RAWINPUT: '0' })
    assert.deepEqual(vaultPadEnvFor(exe, 'darwin'), {}, 'Windows only')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
