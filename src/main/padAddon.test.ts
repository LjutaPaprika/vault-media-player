import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { adopt, disable, enable, listRecords, loadManifest, refresh, removeAll, sha256File, status, type AddonContext } from './padAddon'
import { fakePe } from './fakePe.testutil'

/** Stand-in for Vault's library: anything carrying its version text. */
const library = (v: string): Buffer => Buffer.concat([Buffer.from(`MZ build ${v} `), Buffer.from('Vault Pad XInput (any controller as an Xbox controller)', 'utf16le')])

function drive(): { root: string; ctx: AddonContext; game: string; shipping: string; done: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'vaultdrive-'))
  mkdirSync(join(root, 'data'))
  mkdirSync(join(root, 'app'))
  const bundled = join(root, 'app', 'vault-xinput.dll')
  writeFileSync(bundled, library('1'))
  // a game like Elliot: a launcher stub at the top, the real program deeper down, an installer to ignore
  const g = join(root, 'games', 'pc', 'Elliot')
  mkdirSync(join(g, 'Elliot', 'Binaries', 'Win64'), { recursive: true })
  mkdirSync(join(g, '_Redist'))
  writeFileSync(join(g, 'Elliot.exe'), fakePe(['KERNEL32.dll']))
  writeFileSync(join(g, 'Elliot', 'Binaries', 'Win64', 'Elliot-Win64-Shipping.exe'), fakePe(['KERNEL32.dll', 'XINPUT1_4.dll']))
  writeFileSync(join(g, '_Redist', 'vc_redist.x64.exe'), fakePe(['XINPUT1_3.dll']))
  return {
    root,
    ctx: { driveRoot: root, manifestPath: join(root, 'data', 'vault-pad-addons.json'), bundled },
    game: join(g, 'Elliot.exe'),
    shipping: join(g, 'Elliot', 'Binaries', 'Win64'),
    done: () => rmSync(root, { recursive: true, force: true })
  }
}

test('off: shows where it would go, beside the program that loads XInput, not the launcher or an installer', () => {
  const d = drive()
  try {
    const s = status(d.ctx, { kind: 'game', exe: d.game })
    assert.deepEqual(s, { on: false, files: ['games/pc/Elliot/Elliot/Binaries/Win64/xinput1_4.dll'], problems: [], warnings: [] })
    assert.equal(existsSync(join(d.shipping, 'xinput1_4.dll')), false, 'looking changes nothing')
  } finally { d.done() }
})

test('on, then off: adds exactly Vault\'s file and records it; removing leaves the folder as it was', () => {
  const d = drive()
  try {
    const s = enable(d.ctx, { kind: 'game', exe: d.game })
    const placed = join(d.shipping, 'xinput1_4.dll')
    assert.equal(s.on, true)
    assert.deepEqual(readFileSync(placed), readFileSync(d.ctx.bundled))
    assert.equal(existsSync(`${placed}.vaultpad-tmp`), false, 'no temporary file left behind')
    assert.deepEqual(listRecords(d.ctx).map((r) => [r.file, r.owner]), [['games/pc/Elliot/Elliot/Binaries/Win64/xinput1_4.dll', { kind: 'game', exe: 'games/pc/Elliot/Elliot.exe' }]])
    // on and off as often as wanted
    assert.deepEqual(disable(d.ctx, { kind: 'game', exe: d.game }), { removed: ['games/pc/Elliot/Elliot/Binaries/Win64/xinput1_4.dll'], kept: [] })
    assert.equal(existsSync(placed), false)
    assert.equal(status(d.ctx, { kind: 'game', exe: d.game }).on, false)
    enable(d.ctx, { kind: 'game', exe: d.game })
    assert.equal(existsSync(placed), true)
  } finally { d.done() }
})

test('a library counts only with a program beside it (Windows searches the program\'s folder)', () => {
  const d = drive()
  try {
    const g = join(d.root, 'games', 'pc', 'Elliot')
    // Unreal's Steam library lists XInput but runs inside the game's program: no file beside it
    const steam = join(g, 'Engine', 'Binaries', 'ThirdParty', 'Steamworks', 'Steamv157', 'Win64')
    mkdirSync(steam, { recursive: true })
    writeFileSync(join(steam, 'steam_api64.dll'), fakePe(['XINPUT1_4.dll']))
    assert.deepEqual(status(d.ctx, { kind: 'game', exe: d.game }).files, ['games/pc/Elliot/Elliot/Binaries/Win64/xinput1_4.dll'])
    // a Unity-style game: the program imports nothing, its engine library beside it loads XInput
    const u = join(d.root, 'games', 'pc', 'UnityGame')
    mkdirSync(u)
    writeFileSync(join(u, 'UnityGame.exe'), fakePe(['KERNEL32.dll']))
    writeFileSync(join(u, 'UnityPlayer.dll'), fakePe(['XINPUT9_1_0.dll']))
    assert.deepEqual(status(d.ctx, { kind: 'game', exe: join(u, 'UnityGame.exe') }).files, ['games/pc/UnityGame/xinput9_1_0.dll'])
  } finally { d.done() }
})

test('Vault\'s own file already in one game\'s folder is taken over for that game alone, without ending the one-time scan', () => {
  const d = drive()
  try {
    writeFileSync(join(d.shipping, 'xinput1_4.dll'), library('0'))
    assert.deepEqual(adopt(d.ctx, [], [d.game], false), ['games/pc/Elliot/Elliot/Binaries/Win64/xinput1_4.dll'])
    assert.equal(status(d.ctx, { kind: 'game', exe: d.game }).on, true)
    assert.equal(loadManifest(d.ctx.manifestPath).adoptedAt, undefined)
  } finally { d.done() }
})

test('a file that isn\'t Vault\'s is never replaced', () => {
  const d = drive()
  try {
    const theirs = join(d.shipping, 'xinput1_4.dll')
    writeFileSync(theirs, 'the game\'s own xinput')
    const s = status(d.ctx, { kind: 'game', exe: d.game })
    assert.equal(s.problems.length, 1)
    assert.match(s.problems[0], /already exists and isn't Vault's/)
    assert.throws(() => enable(d.ctx, { kind: 'game', exe: d.game }), /isn't Vault's/)
    assert.equal(readFileSync(theirs, 'utf8'), 'the game\'s own xinput')
    assert.deepEqual(listRecords(d.ctx), [])
  } finally { d.done() }
})

test('a file changed since Vault placed it is never removed', () => {
  const d = drive()
  try {
    enable(d.ctx, { kind: 'game', exe: d.game })
    const placed = join(d.shipping, 'xinput1_4.dll')
    writeFileSync(placed, 'replaced by something else')
    const r = disable(d.ctx, { kind: 'game', exe: d.game })
    assert.deepEqual(r.removed, [])
    assert.match(r.kept[0].why, /changed since Vault placed it/)
    assert.equal(readFileSync(placed, 'utf8'), 'replaced by something else')
    assert.equal(listRecords(d.ctx).length, 1, 'the record stays, so it is still listed')
  } finally { d.done() }
})

test('at launch, a placed file still exactly Vault\'s is updated to this Vault\'s library', () => {
  const d = drive()
  try {
    enable(d.ctx, { kind: 'game', exe: d.game })
    const placed = join(d.shipping, 'xinput1_4.dll')
    assert.deepEqual(refresh(d.ctx, { kind: 'game', exe: d.game }), [], 'already current')
    writeFileSync(d.ctx.bundled, library('2'))          // a newer Vault
    assert.deepEqual(refresh(d.ctx, { kind: 'game', exe: d.game }), ['games/pc/Elliot/Elliot/Binaries/Win64/xinput1_4.dll'])
    assert.deepEqual(readFileSync(placed), library('2'))
    assert.equal(listRecords(d.ctx)[0].sha256, sha256File(d.ctx.bundled))
    // a file someone changed is not updated (nor removed later)
    writeFileSync(placed, 'tampered')
    writeFileSync(d.ctx.bundled, library('3'))
    assert.deepEqual(refresh(d.ctx, { kind: 'game', exe: d.game }), [])
    assert.equal(readFileSync(placed, 'utf8'), 'tampered')
  } finally { d.done() }
})

test('a game that doesn\'t load XInput, and one with anti-cheat, say so', () => {
  const d = drive()
  try {
    const g = join(d.root, 'games', 'pc', 'NoXinput')
    mkdirSync(g)
    writeFileSync(join(g, 'game.exe'), fakePe(['KERNEL32.dll', 'GameInput.dll']))
    const s = status(d.ctx, { kind: 'game', exe: join(g, 'game.exe') })
    assert.deepEqual(s.files, [])
    assert.match(s.problems[0], /doesn't load XInput/)
    assert.throws(() => enable(d.ctx, { kind: 'game', exe: join(g, 'game.exe') }))

    mkdirSync(join(d.root, 'games', 'pc', 'Elliot', 'EasyAntiCheat'))
    assert.match(status(d.ctx, { kind: 'game', exe: d.game }).warnings[0], /anti-cheat/)
  } finally { d.done() }
})

test('emulators use the name they load at run time', () => {
  const d = drive()
  try {
    const exe = join(d.root, 'emulators', 'mesen', 'windows', 'Mesen.exe')
    mkdirSync(join(d.root, 'emulators', 'mesen', 'windows'), { recursive: true })
    writeFileSync(exe, fakePe(['KERNEL32.dll']))
    assert.deepEqual(status(d.ctx, { kind: 'emulator', name: 'mesen' }, exe).files, ['emulators/mesen/windows/xinput9_1_0.dll'])
    enable(d.ctx, { kind: 'emulator', name: 'mesen' }, exe)
    assert.equal(existsSync(join(d.root, 'emulators', 'mesen', 'windows', 'xinput9_1_0.dll')), true)
    assert.match(status(d.ctx, { kind: 'emulator', name: 'shadps4' }, exe).problems[0], /its own way/)
  } finally { d.done() }
})

test('copies placed by hand are recognised by content and taken over; others are not', () => {
  const d = drive()
  try {
    const emu = join(d.root, 'emulators', 'mgba', 'windows')
    mkdirSync(emu, { recursive: true })
    writeFileSync(join(emu, 'mGBA.exe'), fakePe([]))
    writeFileSync(join(emu, 'xinput1_4.dll'), library('0'))
    writeFileSync(join(d.shipping, 'xinput1_4.dll'), library('0'))
    const other = join(d.root, 'emulators', 'xenia', 'windows')
    mkdirSync(other, { recursive: true })
    writeFileSync(join(other, 'xenia.exe'), fakePe([]))
    writeFileSync(join(other, 'xinput1_4.dll'), 'someone else\'s')
    const found = adopt(d.ctx, [{ name: 'mgba', exe: join(emu, 'mGBA.exe') }, { name: 'xenia', exe: join(other, 'xenia.exe') }], [d.game])
    assert.deepEqual(found.sort(), ['emulators/mgba/windows/xinput1_4.dll', 'games/pc/Elliot/Elliot/Binaries/Win64/xinput1_4.dll'])
    assert.equal(status(d.ctx, { kind: 'game', exe: d.game }).on, true)
    assert.equal(status(d.ctx, { kind: 'emulator', name: 'mgba' }, join(emu, 'mGBA.exe')).on, true)
    assert.deepEqual(adopt(d.ctx, [], [d.game]), [], 'only once')
    // and they update like any other
    writeFileSync(d.ctx.bundled, library('2'))
    assert.equal(refresh(d.ctx, { kind: 'emulator', name: 'mgba' }).length, 1)
  } finally { d.done() }
})

test('remove from all removes every file that is still Vault\'s', () => {
  const d = drive()
  try {
    enable(d.ctx, { kind: 'game', exe: d.game })
    const exe = join(d.root, 'emulators', 'mame', 'windows', 'mame.exe')
    mkdirSync(join(d.root, 'emulators', 'mame', 'windows'), { recursive: true })
    writeFileSync(exe, fakePe([]))
    enable(d.ctx, { kind: 'emulator', name: 'mame' }, exe)
    const r = removeAll(d.ctx)
    assert.equal(r.removed.length, 2)
    assert.deepEqual(listRecords(d.ctx), [])
    assert.equal(existsSync(join(d.shipping, 'xinput1_4.dll')), false)
  } finally { d.done() }
})

test('an unreadable log is set aside, not overwritten', () => {
  const d = drive()
  try {
    writeFileSync(d.ctx.manifestPath, '{ not json')
    assert.deepEqual(loadManifest(d.ctx.manifestPath).records, [])
    assert.equal(existsSync(d.ctx.manifestPath), false)
  } finally { d.done() }
})
