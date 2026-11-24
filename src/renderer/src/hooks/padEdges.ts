// The pure part of useController: turning successive gamepad readings into
// presses. Kept free of React and the DOM so it can be tested headless.

export type ControllerButton =
  | 'up' | 'down' | 'left' | 'right'   // D-pad / left stick
  | 'confirm'                            // A / Cross
  | 'back'                               // B / Circle
  | 'menu'                               // Start / Options
  // Reported only to callers that pass extended: true (the book reader).
  | 'x' | 'y'                            // X / Square, Y / Triangle
  | 'lb' | 'rb' | 'lt' | 'rt'            // bumpers and triggers
  | 'view'                               // View / Select / Share

// Standard gamepad button indices (Xbox layout)
export const BUTTON_MAP: Record<number, ControllerButton> = {
  0:  'confirm',  // A
  1:  'back',     // B
  9:  'menu',     // Start
  12: 'up',       // D-pad up
  13: 'down',     // D-pad down
  14: 'left',     // D-pad left
  15: 'right'     // D-pad right
}

// The rest of a standard pad. Opt-in, so screens written against the basic set
// never receive a button they were not built to ignore.
export const EXTENDED_MAP: Record<number, ControllerButton> = {
  2: 'x',
  3: 'y',
  4: 'lb',
  5: 'rb',
  6: 'lt',
  7: 'rt',
  8: 'view'
}

// Left stick axis thresholds
export const STICK_THRESHOLD = 0.5

/** The parts of a Gamepad this needs (a real Gamepad fits). */
export interface PadReading {
  buttons: ReadonlyArray<{ pressed: boolean }>
  axes: ReadonlyArray<number>
}

/** What the last reading looked like. */
export interface PadMemory {
  buttons: boolean[]
  stick: { x: number; y: number }
}

export function emptyMemory(): PadMemory {
  return { buttons: [], stick: { x: 0, y: 0 } }
}

/**
 * Records everything held right now as already down, so none of it counts as a
 * new press. Use whenever the reader starts listening again (mount, focus,
 * re-enabling): its memory is stale from whenever it last listened.
 */
export function absorb(mem: PadMemory, gp: PadReading | null): void {
  if (gp) {
    gp.buttons.forEach((btn, idx) => { mem.buttons[idx] = btn.pressed })
    mem.stick = { x: gp.axes[0] ?? 0, y: gp.axes[1] ?? 0 }
  } else {
    mem.buttons = []
    mem.stick = { x: 0, y: 0 }
  }
}

/**
 * The inputs that went down since the last reading, in a fixed order (buttons by
 * index, then the stick). A button held across any number of readings is one
 * press: it reports again only after it has been seen up.
 */
export function newPresses(mem: PadMemory, gp: PadReading, extended: boolean): ControllerButton[] {
  const out: ControllerButton[] = []

  // ── Buttons ──────────────────────────────────────────────────────────
  gp.buttons.forEach((btn, idx) => {
    const mapped = BUTTON_MAP[idx] ?? (extended ? EXTENDED_MAP[idx] : undefined)
    if (!mapped) return
    const wasPressed = mem.buttons[idx] ?? false
    const isPressed = btn.pressed
    if (isPressed && !wasPressed) out.push(mapped)
    mem.buttons[idx] = isPressed
  })

  // ── Left stick (axes 0 = X, 1 = Y) ───────────────────────────────────
  const ax = gp.axes[0] ?? 0
  const ay = gp.axes[1] ?? 0
  const prev = mem.stick

  if (ax >  STICK_THRESHOLD && prev.x <= STICK_THRESHOLD) out.push('right')
  if (ax < -STICK_THRESHOLD && prev.x >= -STICK_THRESHOLD) out.push('left')
  if (ay >  STICK_THRESHOLD && prev.y <= STICK_THRESHOLD) out.push('down')
  if (ay < -STICK_THRESHOLD && prev.y >= -STICK_THRESHOLD) out.push('up')

  mem.stick = { x: ax, y: ay }
  return out
}
