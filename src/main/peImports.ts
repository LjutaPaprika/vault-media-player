// The libraries a Windows program (.exe or .dll) loads at start or on first use: the names in its import and
// delay-import tables. Only the headers and those tables are read, so a 500 MB game takes milliseconds.
// Used to find which program in a game's folder asks for XInput, and under which name.

import { closeSync, openSync, readSync } from 'fs'

/** Reads `length` bytes at `offset` (fewer at the end of the file). */
export type ReadAt = (offset: number, length: number) => Buffer

interface Section { va: number; vsize: number; raw: number; rawSize: number }

function cString(read: ReadAt, offset: number): string {
  const b = read(offset, 256)
  const end = b.indexOf(0)
  return b.subarray(0, end < 0 ? b.length : end).toString('latin1')
}

/** Imported library names, as written in the file (or [] for anything that isn't a readable program). */
export function parseImports(read: ReadAt): string[] {
  const dos = read(0, 64)
  if (dos.length < 64 || dos.toString('latin1', 0, 2) !== 'MZ') return []
  const pe = dos.readUInt32LE(0x3c)
  const head = read(pe, 24)
  if (head.length < 24 || head.toString('latin1', 0, 4) !== 'PE\0\0') return []
  const sections = head.readUInt16LE(6)
  const optSize = head.readUInt16LE(20)
  const opt = read(pe + 24, optSize)
  if (opt.length < optSize || optSize < 2) return []
  const magic = opt.readUInt16LE(0)
  const dirBase = magic === 0x20b ? 112 : magic === 0x10b ? 96 : -1
  if (dirBase < 0) return []
  const dirCount = opt.readUInt32LE(dirBase - 4)
  const dir = (i: number): { rva: number; size: number } =>
    i < dirCount && dirBase + i * 8 + 8 <= optSize ? { rva: opt.readUInt32LE(dirBase + i * 8), size: opt.readUInt32LE(dirBase + i * 8 + 4) } : { rva: 0, size: 0 }

  const table = read(pe + 24 + optSize, sections * 40)
  const secs: Section[] = []
  for (let i = 0; i < sections && (i + 1) * 40 <= table.length; i++) {
    const o = i * 40
    secs.push({ vsize: table.readUInt32LE(o + 8), va: table.readUInt32LE(o + 12), rawSize: table.readUInt32LE(o + 16), raw: table.readUInt32LE(o + 20) })
  }
  const offsetOf = (rva: number): number => {
    for (const s of secs) {
      if (rva >= s.va && rva < s.va + Math.max(s.vsize, s.rawSize)) return rva - s.va + s.raw
    }
    return -1
  }

  const names: string[] = []
  const collect = (dirIndex: number, entrySize: number, nameAt: number): void => {
    const d = dir(dirIndex)
    const start = d.rva ? offsetOf(d.rva) : -1
    if (start < 0) return
    for (let i = 0; i < 4096; i++) {
      const e = read(start + i * entrySize, entrySize)
      if (e.length < entrySize || e.every((b) => b === 0)) break
      const nameRva = e.readUInt32LE(nameAt)
      const at = nameRva ? offsetOf(nameRva) : -1
      if (at >= 0) names.push(cString(read, at))
    }
  }
  collect(1, 20, 12)  // imports: IMAGE_IMPORT_DESCRIPTOR, Name at +12
  collect(13, 32, 4)  // delay imports: IMAGE_DELAYLOAD_DESCRIPTOR, DllNameRVA at +4
  return names
}

/** The libraries the program at `path` imports, or [] if it can't be read. */
export function readImports(path: string): string[] {
  let fd: number
  try { fd = openSync(path, 'r') } catch { return [] }
  try {
    return parseImports((offset, length) => {
      if (offset < 0 || length <= 0) return Buffer.alloc(0)
      const b = Buffer.alloc(length)
      const n = readSync(fd, b, 0, length, offset)
      return b.subarray(0, n)
    })
  } catch {
    return []
  } finally {
    closeSync(fd)
  }
}

/** The XInput library names a program imports, lower-cased (e.g. ['xinput1_4.dll']). */
export function xinputImports(names: string[]): string[] {
  return [...new Set(names.map((n) => n.toLowerCase()).filter((n) => /^xinput\d[\d_]*\.dll$/.test(n)))]
}
