// Platforms whose emulator differs by OS. SNES runs in Mesen 2 on Windows: it reads XInput, so Vault Pad's
// XInput library gives it any controller (snes9x for Windows reads DirectInput only). The Mac keeps snes9x
// until Mesen is set up there too (its Mac build needs SDL2 installed separately).

/** The emulator to use for `platform` on `os`, when it isn't the platform's usual one; null otherwise. */
export function emulatorOverride(platform: string, os: NodeJS.Platform): string | null {
  if (platform === 'snes' && os === 'win32') return 'mesen'
  return null
}

/** The program's file name (without extension) inside emulators/<name>/<os>/ for Windows and Linux builds. */
export function emulatorExeName(name: string): string {
  if (name === 'dolphin') return 'Dolphin'
  if (name === 'mesen') return 'Mesen'
  return name
}
