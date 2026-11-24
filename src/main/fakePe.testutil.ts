// Test helper: builds minimal Windows program files in memory (see peImports.ts).

/** A minimal 64-bit program: one section holding an import table, a delay-import table and their names. */
export function fakePe(imports: string[], delayImports: string[] = [], pe32 = false): Buffer {
  const b = Buffer.alloc(0x1000)
  b.write('MZ', 0, 'latin1')
  b.writeUInt32LE(0x40, 0x3c)
  b.write('PE\0\0', 0x40, 'latin1')
  const optSize = pe32 ? 224 : 240
  b.writeUInt16LE(pe32 ? 0x14c : 0x8664, 0x44)
  b.writeUInt16LE(1, 0x46)            // sections
  b.writeUInt16LE(optSize, 0x54)      // size of optional header
  const opt = 0x58
  b.writeUInt16LE(pe32 ? 0x10b : 0x20b, opt)
  const dirBase = opt + (pe32 ? 96 : 112)
  b.writeUInt32LE(16, dirBase - 4)    // number of data directories
  const SEC_VA = 0x1000, SEC_RAW = 0x400
  const rva = (fileOffset: number): number => fileOffset - SEC_RAW + SEC_VA
  // section header right after the optional header
  const sec = opt + optSize
  b.write('.idata', sec, 'latin1')
  b.writeUInt32LE(0x800, sec + 8)     // virtual size
  b.writeUInt32LE(SEC_VA, sec + 12)
  b.writeUInt32LE(0x800, sec + 16)    // raw size
  b.writeUInt32LE(SEC_RAW, sec + 20)
  // names from 0x900 on
  let nameAt = 0x900
  const name = (s: string): number => { const at = nameAt; b.write(s + '\0', at, 'latin1'); nameAt += s.length + 1; return rva(at) }
  // import descriptors at 0x400 (20 bytes each, then a zero one)
  imports.forEach((n, i) => b.writeUInt32LE(name(n), 0x400 + i * 20 + 12))
  b.writeUInt32LE(rva(0x400), dirBase + 1 * 8)
  b.writeUInt32LE((imports.length + 1) * 20, dirBase + 1 * 8 + 4)
  // delay-import descriptors at 0x600 (32 bytes each)
  if (delayImports.length) {
    delayImports.forEach((n, i) => { b.writeUInt32LE(1, 0x600 + i * 32); b.writeUInt32LE(name(n), 0x600 + i * 32 + 4) })
    b.writeUInt32LE(rva(0x600), dirBase + 13 * 8)
    b.writeUInt32LE((delayImports.length + 1) * 32, dirBase + 13 * 8 + 4)
  }
  return b
}
