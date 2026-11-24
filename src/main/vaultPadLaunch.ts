// What a program needs at launch when Vault Pad's XInput library sits in its folder (native/vault-xinput):
// the environment that lets it see the library's controllers.
//
// SDL 2 with Raw Input on (its default) ignores every XInput controller and reads Xbox pads through Raw Input
// instead, so the library's controllers, which exist only through XInput, never show up (mGBA, and any game
// built on SDL 2). SDL_JOYSTICK_RAWINPUT=0 makes it use XInput. Programs that don't use SDL ignore it, and SDL 3
// reads Xbox pads through XInput just the same without Raw Input.

import { existsSync, readFileSync } from 'fs'
import { dirname, join } from 'path'

/** The file names the library is placed under (whichever XInput the program loads). */
export const XINPUT_NAMES = ['xinput1_4.dll', 'xinput1_3.dll', 'xinput9_1_0.dll', 'xinput1_2.dll', 'xinput1_1.dll']

// The library's version resource says this, as UTF-16 (FileDescription "Vault Pad XInput (...)").
const MARKER = Buffer.from('Vault Pad XInput', 'utf16le')

/** Whether the bytes of a DLL are Vault Pad's XInput library (and not, say, a game's own xinput file). */
export function isVaultPadXInput(bytes: Buffer): boolean {
  return bytes.includes(MARKER)
}

/** Extra environment for launching `exe`: empty unless Vault Pad's XInput library is in its folder. */
export function vaultPadEnvFor(exe: string, platform: NodeJS.Platform = process.platform): Record<string, string> {
  if (platform !== 'win32') return {}
  const dir = dirname(exe)
  for (const name of XINPUT_NAMES) {
    const p = join(dir, name)
    try {
      if (existsSync(p) && isVaultPadXInput(readFileSync(p))) return { SDL_JOYSTICK_RAWINPUT: '0' }
    } catch { /* unreadable: treat as not ours */ }
  }
  return {}
}
