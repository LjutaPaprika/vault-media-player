// Runs Vault Pad, the controller helper (native/vault-pad), for as long as Vault is open, and passes what it
// reports to the window: every controller SDL knows works in Vault, the Steam Controller included, with no
// Steam and nothing installed. The helper lives in Vault's own folder (resources/vault-pad), so it travels
// with the drive. Without it (a build that lacks it, or a platform with no build yet) the window falls back
// to Chromium's own controller support.

import { app, ipcMain, type BrowserWindow } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'
import { createInterface } from 'readline'
import { applyPadEvent, emptySnapshot, parsePadLine, readTrackpadSettings, trackpadConfigLine, type PadSnapshot, type TrackpadSettings } from './padProtocol'
import { getConfig, setConfig } from './database'

/** Where the helper is: in the packaged app's resources, or in the repo's resources/ during development. */
export function vaultPadPath(): string | null {
  return vaultPadFile(process.platform === 'win32' ? 'vault-pad.exe' : 'vault-pad')
}

/** A file shipped in Vault Pad's folder (the helper, or on Windows vault-xinput.dll), or null if absent. */
export function vaultPadFile(name: string): string | null {
  const dir = process.platform === 'win32' ? 'win-x64' : process.platform === 'darwin' ? `mac-${process.arch}` : null
  const candidates = [join(process.resourcesPath, 'vault-pad', name)]
  if (!app.isPackaged && dir) candidates.push(join(app.getAppPath(), 'resources', dir, 'vault-pad', name))
  return candidates.find((p) => existsSync(p)) ?? null
}

const RESTARTS = 5
const RESTART_WINDOW_MS = 5 * 60_000

let child: ChildProcess | null = null
let snapshot: PadSnapshot = emptySnapshot()
let quitting = false
const crashes: number[] = []

/** The trackpad mouse's settings (config key "trackpad", on the drive), sent to the helper at start and on change. */
const TRACKPAD_KEY = 'trackpad'
let trackpad: TrackpadSettings = readTrackpadSettings(null)

function loadTrackpad(): TrackpadSettings {
  try { return readTrackpadSettings(getConfig(TRACKPAD_KEY)) } catch { return readTrackpadSettings(null) }
}

function sendTrackpad(): void {
  if (child?.stdin && !child.stdin.destroyed) child.stdin.write(trackpadConfigLine(trackpad))
}

export function startVaultPad(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('pad:snapshot', () => snapshot)
  trackpad = loadTrackpad()
  ipcMain.handle('pad:getTrackpad', () => trackpad)
  ipcMain.handle('pad:setTrackpad', (_event, next: unknown) => {
    trackpad = readTrackpadSettings(JSON.stringify(next))
    try { setConfig(TRACKPAD_KEY, JSON.stringify(trackpad)) } catch (e) { console.error('[vault-pad] could not save trackpad settings:', e) }
    sendTrackpad()
    return trackpad
  })
  app.on('will-quit', stopVaultPad)
  launch(getWindow)
}

function launch(getWindow: () => BrowserWindow | null): void {
  const exe = vaultPadPath()
  if (!exe) { console.log('[vault-pad] no helper for this platform; using Chromium controller support'); return }
  const proc = spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  child = proc
  proc.stdin?.on('error', () => { /* the helper is gone; its exit handler restarts it */ })
  sendTrackpad()
  const send = (channel: string, payload: unknown): void => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }
  createInterface({ input: proc.stdout! }).on('line', (line) => {
    const ev = parsePadLine(line)
    if (!ev) return
    applyPadEvent(snapshot, ev)
    send('pad:event', ev)
  })
  createInterface({ input: proc.stderr! }).on('line', (line) => console.error('[vault-pad]', line))
  proc.on('error', (e) => console.error('[vault-pad] could not start:', e.message))
  proc.on('exit', (code) => {
    if (child === proc) child = null
    snapshot = emptySnapshot()
    send('pad:event', { e: 'stopped' })
    if (quitting) return
    // restart after a crash, but give up if it keeps crashing
    const now = Date.now()
    crashes.push(now)
    while (crashes.length && now - crashes[0] > RESTART_WINDOW_MS) crashes.shift()
    console.error(`[vault-pad] exited (code ${code})${crashes.length > RESTARTS ? '; not restarting' : '; restarting'}`)
    if (crashes.length <= RESTARTS) setTimeout(() => { if (!quitting) launch(getWindow) }, 2000)
  })
}

/** Closing its input tells the helper to quit; it is killed if it hasn't within a second. */
export function stopVaultPad(): void {
  quitting = true
  const proc = child
  if (!proc) return
  child = null
  proc.stdin?.end()
  setTimeout(() => { if (proc.exitCode === null) proc.kill() }, 1000).unref()
}
