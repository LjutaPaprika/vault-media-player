// Turning a controller Vault Pad reports (SDL's button numbering) into the browser's "standard" gamepad
// layout, which is what all of Vault's controller code reads:
//   buttons 0 A, 1 B, 2 X, 3 Y, 4 LB, 5 RB, 6 LT, 7 RT, 8 Back/Select, 9 Start, 10 left stick, 11 right stick,
//           12 up, 13 down, 14 left, 15 right, 16 Guide (Xbox / PS / Steam / Home)
//   axes    0 left x, 1 left y, 2 right x, 3 right y (-1..1, y down positive)
// Face buttons follow their printed labels: the button marked A is A even on a Nintendo pad, where it sits
// where Xbox has B. Pads without labels (or PlayStation ones, whose symbols map to positions) go by position.

// SDL_GamepadButton
const SOUTH = 0, EAST = 1, WEST = 2, NORTH = 3, BACK = 4, GUIDE = 5, START = 6, LSTICK = 7, RSTICK = 8,
  LSHOULDER = 9, RSHOULDER = 10, UP = 11, DOWN = 12, LEFT = 13, RIGHT = 14

// SDL_GamepadButtonLabel → standard face index (A/Cross 0, B/Circle 1, X/Square 2, Y/Triangle 3)
const LABEL_TO_FACE: Record<number, number> = { 1: 0, 2: 1, 3: 2, 4: 3, 5: 0, 6: 1, 7: 2, 8: 3 }

/** Standard face index for each of SDL's south, east, west and north buttons. */
export function faceOrder(labels: readonly number[]): [number, number, number, number] {
  const byLabel = labels.map((l) => LABEL_TO_FACE[l])
  // only trust the labels if they name four different buttons
  if (byLabel.every((v) => v !== undefined) && new Set(byLabel).size === 4) return byLabel as [number, number, number, number]
  return [0, 1, 2, 3]
}

/** How far a trigger must be pulled to count as pressed (the browser's own threshold for analog buttons). */
export const TRIGGER_PRESS = 0.1

export interface StandardButton { pressed: boolean; touched: boolean; value: number }
export interface StandardPad { buttons: StandardButton[]; axes: number[] }

const btn = (down: boolean, value = down ? 1 : 0): StandardButton => ({ pressed: down, touched: down || value > 0, value })
const axis = (v: number): number => Math.max(-1, Math.min(1, v / 32767))

export function toStandard(info: Pick<VaultPadInfo, 'labels'>, state: Pick<VaultPadState, 'buttons' | 'sticks' | 'triggers'>): StandardPad {
  const down = (b: number): boolean => ((state.buttons >>> b) & 1) === 1
  const out: StandardButton[] = Array.from({ length: 17 }, () => btn(false))
  const face = faceOrder(info.labels)
  ;[SOUTH, EAST, WEST, NORTH].forEach((sdl, i) => { if (down(sdl)) out[face[i]] = btn(true) })
  out[4] = btn(down(LSHOULDER))
  out[5] = btn(down(RSHOULDER))
  const lt = Math.max(0, Math.min(1, state.triggers[0] / 32767)), rt = Math.max(0, Math.min(1, state.triggers[1] / 32767))
  out[6] = btn(lt >= TRIGGER_PRESS, lt)
  out[7] = btn(rt >= TRIGGER_PRESS, rt)
  out[8] = btn(down(BACK))
  out[9] = btn(down(START))
  out[10] = btn(down(LSTICK))
  out[11] = btn(down(RSTICK))
  out[12] = btn(down(UP))
  out[13] = btn(down(DOWN))
  out[14] = btn(down(LEFT))
  out[15] = btn(down(RIGHT))
  out[16] = btn(down(GUIDE))
  return { buttons: out, axes: state.sticks.map(axis) }
}
