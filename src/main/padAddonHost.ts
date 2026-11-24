// Vault's side of the controller add-on (main/padAddon.ts): the paths it works with, the window's requests,
// and the update at launch. Windows only: the add-on is an XInput library.

import { ipcMain } from 'electron'
import { existsSync } from 'fs'
import { basename } from 'path'
import { getDataPath, getItems } from './database'
import { vaultPadFile } from './vaultPad'
import * as addon from './padAddon'

const EMULATOR_LABELS: Record<string, string> = {
  gopher64: 'gopher64 (N64)',
  dolphin: 'Dolphin (GameCube / Wii)',
  mame: 'MAME (arcade)',
  xemu: 'xemu (Xbox)',
  mgba: 'mGBA (Game Boy / GBA)',
  xenia: 'Xenia (Xbox 360)',
  mesen: 'Mesen 2 (SNES)'
}

function context(driveRoot: string): addon.AddonContext {
  const bundled = vaultPadFile('vault-xinput.dll')
  if (!bundled) throw new Error('This Vault build has no controller add-on (vault-xinput.dll is missing).')
  return { driveRoot, manifestPath: getDataPath('vault-pad-addons.json'), bundled }
}

/** At launch: updates the owner's placed files to this Vault's library. Never blocks a launch. */
export function refreshAddon(driveRoot: string, owner: addon.AddonOwner): void {
  if (process.platform !== 'win32') return
  try {
    const updated = addon.refresh(context(driveRoot), owner)
    if (updated.length) console.log('[vault-pad] add-on updated:', updated.join(', '))
  } catch (e) {
    console.error('[vault-pad] add-on update skipped:', (e as Error).message)
  }
}

type Reply<T> = ({ ok: true } & T) | { ok: false; error: string }
function reply<T extends object>(f: () => T): Reply<T> {
  try { return { ok: true, ...f() } } catch (e) { return { ok: false, error: (e as Error).message } }
}

export interface AddonListEntry { kind: 'game' | 'emulator'; key: string; label: string; status: addon.AddonStatus; installed: boolean }

export function registerPadAddonIpc(resolveRoot: () => string, emulatorExe: (driveRoot: string, name: string) => string): void {
  const supported = process.platform === 'win32'
  const game = (exe: string): addon.AddonOwner => ({ kind: 'game', exe })
  const emu = (name: string): addon.AddonOwner => ({ kind: 'emulator', name })

  ipcMain.handle('padAddon:gameStatus', (_e, exe: string) => {
    if (!supported) return { ok: false, error: 'unsupported' }
    return reply(() => {
      const ctx = context(resolveRoot())
      // Vault's own file already in this game's folder (placed before it was recorded) shows as on, right away
      addon.adopt(ctx, [], [exe], false)
      return { status: addon.status(ctx, game(exe)) }
    })
  })

  ipcMain.handle('padAddon:setGame', (_e, exe: string, on: boolean) => {
    if (!supported) return { ok: false, error: 'unsupported' }
    return reply(() => {
      const ctx = context(resolveRoot())
      if (on) return { status: addon.enable(ctx, game(exe)), kept: [] }
      const r = addon.disable(ctx, game(exe))
      return { status: addon.status(ctx, game(exe)), kept: r.kept }
    })
  })

  ipcMain.handle('padAddon:setEmulator', (_e, name: string, on: boolean) => {
    if (!supported) return { ok: false, error: 'unsupported' }
    return reply(() => {
      const root = resolveRoot()
      const ctx = context(root)
      const exe = emulatorExe(root, name)
      if (on) return { status: addon.enable(ctx, emu(name), exe), kept: [] }
      const r = addon.disable(ctx, emu(name))
      return { status: addon.status(ctx, emu(name), exe), kept: r.kept }
    })
  })

  /** Every emulator the add-on can serve, and every game it is on for. Takes over hand-placed copies once. */
  ipcMain.handle('padAddon:list', () => {
    if (!supported) return { ok: false, error: 'unsupported' }
    return reply(() => {
      const root = resolveRoot()
      const ctx = context(root)
      const emulators = Object.keys(addon.EMULATOR_XINPUT).map((name) => ({ name, exe: emulatorExe(root, name) }))
      const pcGames = (getItems('games') as { filePath?: string; platform?: string }[])
        .filter((g) => g.platform === 'pc' && g.filePath).map((g) => g.filePath as string)
      if (!addon.loadManifest(ctx.manifestPath).adoptedAt) {
        const found = addon.adopt(ctx, emulators.filter((e) => existsSync(e.exe)), pcGames)
        if (found.length) console.log('[vault-pad] took over add-on files already in place:', found.join(', '))
      }
      const entries: AddonListEntry[] = emulators.map((e) => ({
        kind: 'emulator', key: e.name, label: EMULATOR_LABELS[e.name] ?? e.name, installed: existsSync(e.exe),
        status: addon.status(ctx, emu(e.name), e.exe)
      }))
      const gameKeys = new Set<string>()
      for (const r of addon.listRecords(ctx)) {
        if (r.owner.kind !== 'game' || gameKeys.has(r.owner.exe.toLowerCase())) continue
        gameKeys.add(r.owner.exe.toLowerCase())
        const exe = addon.toAbs(root, r.owner.exe)
        entries.push({ kind: 'game', key: exe, label: gameTitle(root, exe), installed: existsSync(exe), status: addon.status(ctx, game(exe)) })
      }
      return { entries }
    })
  })

  ipcMain.handle('padAddon:removeAll', () => {
    if (!supported) return { ok: false, error: 'unsupported' }
    return reply(() => addon.removeAll(context(resolveRoot())))
  })
}

/** A game's name for the list: its folder under games/pc. */
function gameTitle(root: string, exe: string): string {
  return basename(addon.gameFolder(root, exe))
}
