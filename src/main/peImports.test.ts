import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { parseImports, readImports, xinputImports, type ReadAt } from './peImports'
import { fakePe } from './fakePe.testutil'

const reader = (buf: Buffer): ReadAt => (o, n) => buf.subarray(Math.max(0, o), Math.max(0, o) + n)

test('reads normal and delayed imports from a 64-bit program', () => {
  const pe = fakePe(['KERNEL32.dll', 'XINPUT1_4.dll'], ['xinput9_1_0.dll'])
  assert.deepEqual(parseImports(reader(pe)), ['KERNEL32.dll', 'XINPUT1_4.dll', 'xinput9_1_0.dll'])
})

test('reads a 32-bit program too', () => {
  assert.deepEqual(parseImports(reader(fakePe(['XINPUT1_3.dll'], [], true))), ['XINPUT1_3.dll'])
})

test('anything that is not a program reads as no imports', () => {
  assert.deepEqual(parseImports(reader(Buffer.from('not a program at all'))), [])
  assert.deepEqual(parseImports(reader(Buffer.alloc(0))), [])
  const broken = fakePe(['XINPUT1_4.dll']); broken.write('XX', 0x40, 'latin1')
  assert.deepEqual(parseImports(reader(broken)), [])
})

test('picks out the XInput names, lower-cased and once each', () => {
  assert.deepEqual(xinputImports(['KERNEL32.dll', 'XINPUT1_4.dll', 'xinput1_4.dll', 'XInput9_1_0.dll', 'xinputhelper.dll']), ['xinput1_4.dll', 'xinput9_1_0.dll'])
})

test('reads a program file from disk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pe-'))
  try {
    const p = join(dir, 'game.exe')
    writeFileSync(p, fakePe(['XINPUT1_4.dll', 'd3d12.dll']))
    assert.deepEqual(readImports(p), ['XINPUT1_4.dll', 'd3d12.dll'])
    assert.deepEqual(readImports(join(dir, 'missing.exe')), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
