// A game's controller map: which of your controller's inputs acts as which Xbox input or keyboard key. Vault
// keeps one per game on the drive and hands it to Vault Pad's XInput add-on at launch in VAULT_PAD_MAP
// (native/vault-xinput/remap.h reads it, and documents the format). Pure, so the renderer's controls panel uses
// it too and it is tested headless.

/** Inputs, in the order the controls panel lists them. Face buttons go by label; l4/l5/r4/r5 are the paddles. */
export const MAP_INPUTS = [
  'a', 'b', 'x', 'y', 'lb', 'rb', 'lt', 'rt', 'ls', 'rs', 'view', 'menu',
  'up', 'down', 'left', 'right', 'l4', 'l5', 'r4', 'r5'
] as const
export type MapInput = (typeof MAP_INPUTS)[number]

export const PADDLES: readonly MapInput[] = ['l4', 'l5', 'r4', 'r5']

/** What an input can do: an Xbox input (not a paddle: an Xbox pad has none), 'none', or 'key:<KeyboardEvent.code>' */
export type MapOutput = string
export type ControllerMap = Partial<Record<MapInput, MapOutput>>

const LABELS: Record<string, string> = {
  a: 'A', b: 'B', x: 'X', y: 'Y', lb: 'LB', rb: 'RB', lt: 'LT', rt: 'RT', ls: 'L3', rs: 'R3', view: 'View', menu: 'Menu',
  up: 'D-pad up', down: 'D-pad down', left: 'D-pad left', right: 'D-pad right', guide: 'Guide',
  l4: 'L4', l5: 'L5', r4: 'R4', r5: 'R5'
}

// Keys remap.h knows by name, besides KeyA-KeyZ, Digit0-Digit9 and F1-F24
const NAMED_KEYS = new Set([
  'Escape', 'Enter', 'Space', 'Tab', 'Backspace', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft',
  'AltRight', 'CapsLock', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Insert', 'Delete', 'Home', 'End',
  'PageUp', 'PageDown', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote',
  'Backquote', 'Comma', 'Period', 'Slash', 'Numpad0', 'Numpad1', 'Numpad2', 'Numpad3', 'Numpad4', 'Numpad5',
  'Numpad6', 'Numpad7', 'Numpad8', 'Numpad9', 'NumpadAdd', 'NumpadSubtract', 'NumpadMultiply', 'NumpadDivide',
  'NumpadEnter', 'NumpadDecimal'
])

/** Whether the add-on can press this key (a KeyboardEvent.code). */
export function isMappableKey(code: string): boolean {
  return /^Key[A-Z]$/.test(code) || /^Digit[0-9]$/.test(code) || /^F([1-9]|1[0-9]|2[0-4])$/.test(code) || NAMED_KEYS.has(code)
}

const isInput = (s: string): s is MapInput => (MAP_INPUTS as readonly string[]).includes(s)
const isPaddle = (s: string): boolean => (PADDLES as readonly string[]).includes(s)

export function isValidOutput(out: string): boolean {
  if (out === 'none' || out === 'guide') return true
  if (out.startsWith('key:')) return isMappableKey(out.slice(4))
  return isInput(out) && !isPaddle(out)
}

/** What an input does when the map doesn't say: itself, and the paddles nothing. */
export function defaultOutput(input: MapInput): MapOutput {
  return isPaddle(input) ? 'none' : input
}

export function outputOf(map: ControllerMap, input: MapInput): MapOutput {
  return map[input] ?? defaultOutput(input)
}

/** A map from anywhere (the drive, the renderer): valid pairs only, and none that only repeat the default. */
export function cleanMap(raw: unknown): ControllerMap {
  const out: ControllerMap = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!isInput(k) || typeof v !== 'string' || !isValidOutput(v) || v === defaultOutput(k)) continue
    out[k] = v
  }
  return out
}

/** The map as VAULT_PAD_MAP's text ('' when it changes nothing). */
export function mapEnvText(map: ControllerMap): string {
  const clean = cleanMap(map)
  return MAP_INPUTS.filter((i) => clean[i] !== undefined).map((i) => `${i}=${clean[i]}`).join(',')
}

/** Sets one input; the result is clean (setting an input to its default removes it). */
export function setInput(map: ControllerMap, input: MapInput, out: MapOutput): ControllerMap {
  return cleanMap({ ...map, [input]: out })
}

/** How the panel names an input or an output. */
export function inputLabel(input: string): string {
  return LABELS[input] ?? input
}

export function outputLabel(out: MapOutput): string {
  if (out === 'none') return '—'
  if (out.startsWith('key:')) return keyLabel(out.slice(4))
  return inputLabel(out)
}

function keyLabel(code: string): string {
  if (/^Key[A-Z]$/.test(code)) return `Key ${code.slice(3)}`
  if (/^Digit[0-9]$/.test(code)) return `Key ${code.slice(5)}`
  if (/^F\d+$/.test(code)) return code
  const words: Record<string, string> = { Escape: 'Esc', ControlLeft: 'Ctrl', ControlRight: 'Right Ctrl', ShiftLeft: 'Shift',
    ShiftRight: 'Right Shift', AltLeft: 'Alt', AltRight: 'Right Alt', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' }
  return words[code] ?? code.replace(/([a-z])([A-Z0-9])/g, '$1 $2')
}

// ── Reading a press: SDL buttons (the helper's state bits) to map inputs ──

// SDL_GamepadButton numbers. Face buttons are positions (south, east, west, north); their labels say which is A.
const SDL_TO_INPUT: Record<number, MapInput> = {
  4: 'view', 6: 'menu', 7: 'ls', 8: 'rs', 9: 'lb', 10: 'rb', 11: 'up', 12: 'down', 13: 'left', 14: 'right',
  16: 'r4', 17: 'l4', 18: 'r5', 19: 'l5'
}
// SDL_GamepadButtonLabel: 1 A, 2 B, 3 X, 4 Y, 5 Cross, 6 Circle, 7 Square, 8 Triangle
const LABEL_TO_INPUT: Record<number, MapInput> = { 1: 'a', 2: 'b', 3: 'x', 4: 'y', 5: 'a', 6: 'b', 7: 'x', 8: 'y' }
const POSITIONAL: MapInput[] = ['a', 'b', 'x', 'y']

/** Which map inputs are held in a helper state (buttons bits, triggers 0..32767), face buttons by label. */
export function heldInputs(buttons: number, triggers: [number, number], labels: [number, number, number, number]): Set<MapInput> {
  const held = new Set<MapInput>()
  const byLabel = labels.map((l) => LABEL_TO_INPUT[l])
  const face = new Set(byLabel).size === 4 && byLabel.every(Boolean) ? byLabel : POSITIONAL
  for (let i = 0; i < 4; i++) if (buttons & (1 << i)) held.add(face[i])
  for (const [bit, input] of Object.entries(SDL_TO_INPUT)) if ((buttons >>> Number(bit)) & 1) held.add(input)
  // past XInput's threshold (30 of 255)
  if (triggers[0] > 3855) held.add('lt')
  if (triggers[1] > 3855) held.add('rt')
  return held
}
