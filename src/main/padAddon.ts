// Vault Pad's add-on: its XInput library (native/vault-xinput) placed beside a game's or emulator's program,
// so any controller works there as an Xbox pad. Turned on and off per game (and per emulator), with these rules:
// - It is only ever added where no file of that name exists; a file that isn't Vault's is never replaced.
// - Every file Vault places is recorded (drive-relative path + SHA-256) in data/vault-pad-addons.json, and only a
//   file that still matches its record is ever removed or updated.
// - Files are written under a temporary name, checked, then renamed into place.
// - At launch, a placed file that is still exactly Vault's is updated to the library this Vault carries.
// Kept free of Electron so it is tested headless; main/padAddonHost.ts supplies the paths.

import { createHash } from 'crypto'
import { copyFileSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, type Dirent } from 'fs'
import { dirname, join, relative, sep } from 'path'
import { readImports, xinputImports } from './peImports'
import { isVaultPadXInput, XINPUT_NAMES } from './vaultPadLaunch'

export type AddonOwner = { kind: 'game'; exe: string } | { kind: 'emulator'; name: string }

export interface AddonRecord {
  /** where the file is, relative to the drive's root, with forward slashes */
  file: string
  /** a game by its library program (drive-relative), or an emulator by name */
  owner: { kind: 'game'; exe: string } | { kind: 'emulator'; name: string }
  sha256: string
  placedAt: string
  updatedAt?: string
}

export interface AddonManifest { version: 1; records: AddonRecord[]; adoptedAt?: string }

export interface AddonTarget {
  /** absolute folder the file goes in */
  dir: string
  /** the XInput name the program loads there */
  name: string
  /** the program that loads it (for the preview) */
  program: string
}

export interface AddonContext {
  driveRoot: string
  manifestPath: string
  /** the library this Vault carries */
  bundled: string
}

export interface AddonStatus {
  on: boolean
  /** files in place now (when on) or to be added (when off), drive-relative */
  files: string[]
  /** why it can't be turned on */
  problems: string[]
  /** things to know before turning it on */
  warnings: string[]
}

/** Which XInput each emulator loads (most load it at run time, so their imports don't show it). */
export const EMULATOR_XINPUT: Record<string, string> = {
  gopher64: 'xinput1_4.dll',
  dolphin: 'xinput1_4.dll',
  mame: 'xinput1_4.dll',
  xemu: 'xinput1_4.dll',
  mgba: 'xinput1_4.dll',
  xenia: 'xinput1_4.dll',
  mesen: 'xinput9_1_0.dll'
}

// ── small helpers ──

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex').toUpperCase()
}

export const toRel = (driveRoot: string, abs: string): string => relative(driveRoot, abs).split(sep).join('/')
export const toAbs = (driveRoot: string, rel: string): string => join(driveRoot, ...rel.split('/'))

const sameOwner = (a: AddonRecord['owner'], b: AddonRecord['owner']): boolean =>
  a.kind === b.kind && (a.kind === 'game' ? a.exe.toLowerCase() === (b as { exe: string }).exe.toLowerCase() : a.name === (b as { name: string }).name)

/** The record's owner for a live owner (game programs are stored drive-relative). */
export function recordOwner(ctx: AddonContext, owner: AddonOwner): AddonRecord['owner'] {
  return owner.kind === 'game' ? { kind: 'game', exe: toRel(ctx.driveRoot, owner.exe) } : owner
}

export function loadManifest(path: string): AddonManifest {
  try {
    const m = JSON.parse(readFileSync(path, 'utf8')) as AddonManifest
    if (m && m.version === 1 && Array.isArray(m.records)) return m
  } catch { /* missing or unreadable */ }
  // an unreadable log is kept aside rather than overwritten
  if (existsSync(path)) { try { renameSync(path, `${path}.unreadable-${Date.now()}`) } catch { /* leave it */ } }
  return { version: 1, records: [] }
}

export function saveManifest(path: string, m: AddonManifest): void {
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(m, null, 2))
  rmSync(path, { force: true })
  renameSync(tmp, path)
}

const busy = (e: unknown): boolean => ['EBUSY', 'EPERM', 'EACCES'].includes((e as NodeJS.ErrnoException)?.code ?? '')

/** Copies `src` to `dest` under a temporary name, checks it, then renames it into place. */
function placeChecked(src: string, dest: string, expected: string): void {
  const tmp = `${dest}.vaultpad-tmp`
  copyFileSync(src, tmp)
  if (sha256File(tmp) !== expected) { rmSync(tmp, { force: true }); throw new Error(`The copy of the add-on to ${dest} did not check out; nothing was changed.`) }
  renameSync(tmp, dest)
}

// ── finding where it goes ──

const SKIP_DIRS = /^(_?common ?redist|_?redist(ributables?)?|directx|dotnet|vcredist|prerequisites|_?installers?|__installer|support|\.git)$/i
const SKIP_FILES = /^(unins\d*|.*setup.*|vc_?redist.*|dxwebsetup|crashreport.*|unitycrashhandler.*|quicksfv)\.exe$/i
const ANTI_CHEAT = /easyanticheat|battleye|anticheat|eac_launcher|beservice|vanguard|nprotect|xigncode/i

/** The game's own folder: games/pc/<name> for a program inside it, else the program's folder. */
export function gameFolder(driveRoot: string, exe: string): string {
  const parts = toRel(driveRoot, exe).split('/')
  if (parts.length >= 4 && parts[0].toLowerCase() === 'games' && parts[1].toLowerCase() === 'pc') return join(driveRoot, parts[0], parts[1], parts[2])
  return dirname(exe)
}

/** Every program (.exe / .dll) under `folder`, a few levels deep, skipping installers and redistributables. */
function walkPrograms(folder: string, depth = 6): { programs: string[]; antiCheat: string[] } {
  const programs: string[] = []
  const antiCheat: string[] = []
  const walk = (dir: string, d: number): void => {
    let entries: Dirent[]
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const p = join(dir, e.name)
      if (ANTI_CHEAT.test(e.name)) antiCheat.push(p)
      if (e.isDirectory()) { if (d > 0 && !SKIP_DIRS.test(e.name)) walk(p, d - 1) }
      else if (/\.(exe|dll)$/i.test(e.name) && !SKIP_FILES.test(e.name) && !XINPUT_NAMES.includes(e.name.toLowerCase())) programs.push(p)
    }
  }
  walk(folder, depth)
  return { programs, antiCheat }
}

/** Where a game's add-on goes: next to each program that loads XInput, or that has a library beside it that does. */
export function findGameTargets(folder: string): { targets: AddonTarget[]; antiCheat: string[] } {
  const { programs, antiCheat } = walkPrograms(folder)
  const exeDirs = new Set(programs.filter((p) => /\.exe$/i.test(p)).map((p) => dirname(p).toLowerCase()))
  const targets: AddonTarget[] = []
  for (const p of programs) {
    const names = xinputImports(readImports(p))
    if (names.length === 0) continue
    // Windows looks for a library's XInput in the folder of the PROGRAM it runs in, not the library's own. So a
    // library counts only with a program beside it (UnityPlayer.dll next to Game.exe, Mesen's core next to
    // Mesen.exe); one off in a folder of its own (Unreal's ThirdParty/Steamworks/...) runs in the game's program,
    // which is found by its own imports.
    const dir = dirname(p)
    if (/\.dll$/i.test(p) && !exeDirs.has(dir.toLowerCase())) continue
    for (const name of names) {
      if (!targets.some((t) => t.dir === dir && t.name === name)) targets.push({ dir, name, program: p })
    }
  }
  return { targets, antiCheat }
}

// ── status, on, off, update ──

function recordsFor(m: AddonManifest, owner: AddonRecord['owner']): AddonRecord[] {
  return m.records.filter((r) => sameOwner(r.owner, owner))
}

/** Where the add-on would go for this owner (empty for a game that doesn't load XInput at start). */
export function plan(ctx: AddonContext, owner: AddonOwner, emulatorExe?: string): { targets: AddonTarget[]; warnings: string[]; problems: string[] } {
  const warnings: string[] = []
  const problems: string[] = []
  let targets: AddonTarget[] = []
  if (owner.kind === 'emulator') {
    const name = EMULATOR_XINPUT[owner.name]
    if (!name || !emulatorExe) problems.push('This emulator reads controllers its own way; the add-on isn\'t needed or can\'t help it.')
    else if (!existsSync(emulatorExe)) problems.push('The emulator isn\'t on the drive.')
    else targets = [{ dir: dirname(emulatorExe), name, program: emulatorExe }]
  } else {
    const found = findGameTargets(gameFolder(ctx.driveRoot, owner.exe))
    targets = found.targets
    if (targets.length === 0) problems.push('This game doesn\'t load XInput when it starts, so the add-on probably can\'t help it (it may read controllers another way, such as GameInput).')
    if (found.antiCheat.length) warnings.push('This game has anti-cheat, which may treat an added file as tampering. Leave the add-on off for it unless you are sure.')
  }
  for (const t of targets) {
    const p = join(t.dir, t.name)
    if (existsSync(p) && !isVaultPadXInput(readFileSync(p))) problems.push(`${toRel(ctx.driveRoot, p)} already exists and isn't Vault's, so it won't be replaced.`)
  }
  return { targets, warnings, problems }
}

export function status(ctx: AddonContext, owner: AddonOwner, emulatorExe?: string): AddonStatus {
  const recs = recordsFor(loadManifest(ctx.manifestPath), recordOwner(ctx, owner))
  if (recs.length) return { on: true, files: recs.map((r) => r.file), problems: [], warnings: [] }
  const p = plan(ctx, owner, emulatorExe)
  return { on: false, files: p.targets.map((t) => toRel(ctx.driveRoot, join(t.dir, t.name))), problems: p.problems, warnings: p.warnings }
}

/** Turns the add-on on: adds the library at every target (or takes over a copy of Vault's already there). */
export function enable(ctx: AddonContext, owner: AddonOwner, emulatorExe?: string): AddonStatus {
  const p = plan(ctx, owner, emulatorExe)
  if (p.problems.length) throw new Error(p.problems.join(' '))
  const m = loadManifest(ctx.manifestPath)
  const own = recordOwner(ctx, owner)
  const bundledHash = sha256File(ctx.bundled)
  const now = new Date().toISOString()
  for (const t of p.targets) {
    const dest = join(t.dir, t.name)
    const rel = toRel(ctx.driveRoot, dest)
    if (m.records.some((r) => r.file.toLowerCase() === rel.toLowerCase())) continue
    if (existsSync(dest)) {
      // Vault's own file, placed before there was a record (checked in plan): record it as it is
      m.records.push({ file: rel, owner: own, sha256: sha256File(dest), placedAt: now })
    } else {
      placeChecked(ctx.bundled, dest, bundledHash)
      m.records.push({ file: rel, owner: own, sha256: bundledHash, placedAt: now })
    }
    saveManifest(ctx.manifestPath, m)
  }
  return status(ctx, owner, emulatorExe)
}

export interface RemoveResult { removed: string[]; kept: { file: string; why: string }[] }

function removeRecords(ctx: AddonContext, pick: (r: AddonRecord) => boolean): RemoveResult {
  const m = loadManifest(ctx.manifestPath)
  const out: RemoveResult = { removed: [], kept: [] }
  for (const r of m.records.filter(pick)) {
    const abs = toAbs(ctx.driveRoot, r.file)
    if (!existsSync(abs)) { m.records = m.records.filter((x) => x !== r); out.removed.push(r.file); continue }
    if (sha256File(abs) !== r.sha256) { out.kept.push({ file: r.file, why: 'it has changed since Vault placed it, so it was left alone' }); continue }
    try {
      rmSync(abs)
      m.records = m.records.filter((x) => x !== r)
      out.removed.push(r.file)
    } catch (e) {
      out.kept.push({ file: r.file, why: busy(e) ? 'it is in use: close the game or emulator first' : String((e as Error).message) })
    }
  }
  saveManifest(ctx.manifestPath, m)
  return out
}

/** Turns the add-on off: removes each recorded file that is still exactly Vault's. */
export function disable(ctx: AddonContext, owner: AddonOwner): RemoveResult {
  const own = recordOwner(ctx, owner)
  return removeRecords(ctx, (r) => sameOwner(r.owner, own))
}

export function removeAll(ctx: AddonContext): RemoveResult {
  return removeRecords(ctx, () => true)
}

/** At launch: brings each of the owner's files that is still exactly Vault's up to the library this Vault carries. */
export function refresh(ctx: AddonContext, owner: AddonOwner): string[] {
  const m = loadManifest(ctx.manifestPath)
  const own = recordOwner(ctx, owner)
  const bundledHash = sha256File(ctx.bundled)
  const updated: string[] = []
  for (const r of recordsFor(m, own)) {
    if (r.sha256 === bundledHash) continue
    const abs = toAbs(ctx.driveRoot, r.file)
    if (!existsSync(abs) || sha256File(abs) !== r.sha256) continue
    const tmp = `${abs}.vaultpad-tmp`
    try {
      copyFileSync(ctx.bundled, tmp)
      if (sha256File(tmp) !== bundledHash) { rmSync(tmp, { force: true }); continue }
      rmSync(abs)        // fails while the program has it loaded: then this is left for next time
      renameSync(tmp, abs)
      r.sha256 = bundledHash
      r.updatedAt = new Date().toISOString()
      updated.push(r.file)
    } catch {
      rmSync(tmp, { force: true })
    }
  }
  if (updated.length) saveManifest(ctx.manifestPath, m)
  return updated
}

/**
 * Records copies of Vault's library that are in place without a record (placed by hand before this existed):
 * in the emulators' folders, and in the given games' folders. Recognised by content, never by name.
 */
export function adopt(ctx: AddonContext, emulators: { name: string; exe: string }[], games: string[], markDone = true): string[] {
  const m = loadManifest(ctx.manifestPath)
  const known = new Set(m.records.map((r) => r.file.toLowerCase()))
  const found: string[] = []
  const take = (abs: string, owner: AddonRecord['owner']): void => {
    const rel = toRel(ctx.driveRoot, abs)
    if (known.has(rel.toLowerCase())) return
    let bytes: Buffer
    try { bytes = readFileSync(abs) } catch { return }
    if (!isVaultPadXInput(bytes)) return
    m.records.push({ file: rel, owner, sha256: createHash('sha256').update(bytes).digest('hex').toUpperCase(), placedAt: statSync(abs).mtime.toISOString() })
    known.add(rel.toLowerCase())
    found.push(rel)
  }
  for (const e of emulators) {
    for (const n of XINPUT_NAMES) { const p = join(dirname(e.exe), n); if (existsSync(p)) take(p, { kind: 'emulator', name: e.name }) }
  }
  for (const exe of games) {
    const walk = (dir: string, d: number): void => {
      let entries: Dirent[]
      try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const e of entries) {
        if (e.isDirectory()) { if (d > 0 && !SKIP_DIRS.test(e.name)) walk(join(dir, e.name), d - 1) }
        else if (XINPUT_NAMES.includes(e.name.toLowerCase())) take(join(dir, e.name), { kind: 'game', exe: toRel(ctx.driveRoot, exe) })
      }
    }
    walk(gameFolder(ctx.driveRoot, exe), 6)
  }
  if (markDone) m.adoptedAt = new Date().toISOString()
  if (found.length || markDone) saveManifest(ctx.manifestPath, m)
  return found
}

/** Every recorded file, for the Settings list. */
export function listRecords(ctx: AddonContext): AddonRecord[] {
  return loadManifest(ctx.manifestPath).records
}

