// Pad readings in, presses out: one press per push, and a held direction repeating, first after a pause and
// then faster. The D-pad and left stick make one direction between them, so holding both (or a stick that
// wobbles past the line) never moves twice. Kept free of the DOM so it can be tested headless.

import type { Dir } from './spatial'

export type PadPress =
  | Dir
  | 'confirm' | 'back' | 'menu' | 'view'
  | 'x' | 'y' | 'lb' | 'rb' | 'lt' | 'rt'

/** The parts of a Gamepad this needs (a real Gamepad fits). */
export interface PadReading {
  buttons: ReadonlyArray<{ pressed: boolean }>
  axes: ReadonlyArray<number>
}

// Standard gamepad layout (Vault Pad maps every controller onto it, face buttons by label)
const BUTTONS: Record<number, PadPress> = {
  0: 'confirm', 1: 'back', 2: 'x', 3: 'y', 4: 'lb', 5: 'rb', 6: 'lt', 7: 'rt', 8: 'view', 9: 'menu'
}
const DPAD: Record<number, Dir> = { 12: 'up', 13: 'down', 14: 'left', 15: 'right' }

export const TIMING = {
  /** Before a held direction starts repeating */
  delay: 300,
  /** Between repeats */
  interval: 110,
  /** Between repeats once it has repeated `fastAfter` times */
  fast: 60,
  fastAfter: 6
}
/** The stick counts as pushed past this, and as let go below `STICK_OFF` (so a wobble at the line is one push). */
export const STICK_ON = 0.5
export const STICK_OFF = 0.3

export interface PadState {
  buttons: boolean[]
  stick: Dir | null
  /** The direction being held, when it next repeats, and how many times it has */
  held: { dir: Dir; next: number; count: number } | null
}

export function createPadState(): PadState {
  return { buttons: [], stick: null, held: null }
}

function stickDir(prev: Dir | null, x: number, y: number): Dir | null {
  // Keep a direction while the stick is still that way past the lower line
  if (prev === 'left' && x < -STICK_OFF) return prev
  if (prev === 'right' && x > STICK_OFF) return prev
  if (prev === 'up' && y < -STICK_OFF) return prev
  if (prev === 'down' && y > STICK_OFF) return prev
  if (Math.max(Math.abs(x), Math.abs(y)) < STICK_ON) return null
  // One axis at a time: whichever is pushed further
  if (Math.abs(x) >= Math.abs(y)) return x > 0 ? 'right' : 'left'
  return y > 0 ? 'down' : 'up'
}

function heldDir(state: PadState, gp: PadReading): Dir | null {
  for (const [i, d] of Object.entries(DPAD)) if (gp.buttons[Number(i)]?.pressed) return d
  return state.stick
}

/** Records everything held now as already down: nothing held now becomes a press later. */
export function absorbPad(state: PadState, gp: PadReading | null, now: number): void {
  if (!gp) { state.buttons = []; state.stick = null; state.held = null; return }
  gp.buttons.forEach((b, i) => { state.buttons[i] = b.pressed })
  state.stick = stickDir(state.stick, gp.axes[0] ?? 0, gp.axes[1] ?? 0)
  const dir = heldDir(state, gp)
  // A held direction waits out the full pause before it repeats, as if it had just been pushed
  state.held = dir ? { dir, next: now + TIMING.delay, count: 0 } : null
}

/** The presses since the last reading: new button pushes in index order, then the direction (new or repeating). */
export function readPad(state: PadState, gp: PadReading, now: number): PadPress[] {
  const out: PadPress[] = []
  gp.buttons.forEach((b, i) => {
    const was = state.buttons[i] ?? false
    state.buttons[i] = b.pressed
    const name = BUTTONS[i]
    if (name && b.pressed && !was) out.push(name)
  })
  state.stick = stickDir(state.stick, gp.axes[0] ?? 0, gp.axes[1] ?? 0)
  const dir = heldDir(state, gp)
  if (!dir) {
    state.held = null
  } else if (!state.held || state.held.dir !== dir) {
    state.held = { dir, next: now + TIMING.delay, count: 0 }
    out.push(dir)
  } else if (now >= state.held.next) {
    state.held.count++
    state.held.next = now + (state.held.count >= TIMING.fastAfter ? TIMING.fast : TIMING.interval)
    out.push(dir)
  }
  return out
}
