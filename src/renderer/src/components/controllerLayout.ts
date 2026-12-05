// The controls panel's controller drawing, worked out without the DOM: which callouts a page shows (a game's
// context, through the player's controller map) and where their labels sit, in two columns beside the drawing
// with a line to each button. Tested headless (controllerLayout.test.ts).

import { PADDLES, outputLabel, outputOf, type ControllerMap, type MapInput } from '../../../main/controllerMap'
import type { ControlContext, ControlKey } from '../../../main/gameControls'
import { FACE, PART } from './controllerShape'

/** The drawing's coordinate space (the SVG viewBox) */
export const VIEW = { w: 1280, h: 640 }
/** Where the label columns meet their lines: left labels end here, right ones start here */
export const COL = { left: 372, right: 908, top: 40, bottom: 600 }
/** Label line heights: the first use, then each further one */
export const LINE = { first: 24, more: 19, gap: 12 }

/** L and R: the label columns; T: above the drawing (View and Menu, whose lines would cross the face buttons) */
type Side = 'L' | 'R' | 'T'
// Each part's center on the drawing (controllerShape.ts), its column, and its radius: a line starts at the edge.
// l4-r5 are the back paddles, drawn dashed on the grips.
const { ls, rs, dpad, face, view, menu, paddles } = PART
const D = dpad.arm * 0.6
export const ANCHORS: Record<string, [number, number, Side, number]> = {
  lt: [...PART.lt, 'L', 0], lb: [...PART.lb, 'L', 0], view: [...view.c, 'T', view.r], menu: [...menu.c, 'T', menu.r],
  lstick: [...ls.c, 'L', ls.r], ls: [...ls.c, 'L', ls.r], dpad: [...dpad.c, 'L', 0],
  up: [dpad.c[0], dpad.c[1] - D, 'L', 0], left: [dpad.c[0] - D, dpad.c[1], 'L', 0],
  right: [dpad.c[0] + D, dpad.c[1], 'L', 0], down: [dpad.c[0], dpad.c[1] + D, 'L', 0],
  l4: [...paddles.l4.c, 'L', 0], l5: [...paddles.l5.c, 'L', 0],
  rt: [...PART.rt, 'R', 0], rb: [...PART.rb, 'R', 0],
  y: [...FACE.y, 'R', face.r], x: [...FACE.x, 'R', face.r], b: [...FACE.b, 'R', face.r], a: [...FACE.a, 'R', face.r],
  rstick: [...rs.c, 'R', rs.r], rs: [...rs.c, 'R', rs.r],
  r4: [...paddles.r4.c, 'R', 0], r5: [...paddles.r5.c, 'R', 0]
}

// Lines that would cross another button take a detour: X's goes through the middle of the face buttons and out
// between Y and B, then past B before turning toward its label
const XOUT = face.c[1] - face.off * 0.72
export const VIA: Record<string, [number, number][]> = {
  x: [[face.c[0], face.c[1]], [face.c[0] + face.off * 0.72, XOUT], [FACE.b[0] + face.r + 12, XOUT]]
}

export interface Callout {
  id: string
  side: Side
  ax: number
  ay: number
  /** the part's radius: its line starts at the edge */
  r: number
  /** points the line passes through on its way out of the drawing */
  via?: [number, number][]
  /** the input this label remaps (sticks' movement and a merged D-pad label remap nothing) */
  input?: MapInput
  /** the button, as printed on the label ("LT", "L stick") */
  badge: string
  /** its uses on this page, main one first */
  lines: string[]
  /** the Xbox button (or key) a remapped input acts as */
  tag?: string
  /** the map switched it off */
  off?: boolean
  changed?: boolean
}

const BADGE: Record<string, string> = {
  lstick: 'L stick', rstick: 'R stick', ls: 'L3', rs: 'R3', lt: 'LT', rt: 'RT', lb: 'LB', rb: 'RB', view: 'View',
  menu: 'Menu', a: 'A', b: 'B', x: 'X', y: 'Y', up: 'D-pad ↑', down: 'D-pad ↓', left: 'D-pad ←', right: 'D-pad →',
  dpad: 'D-pad', l4: 'L4', l5: 'L5', r4: 'R4', r5: 'R5'
}

const BUTTONS: MapInput[] = ['a', 'b', 'x', 'y', 'lb', 'rb', 'lt', 'rt', 'ls', 'rs', 'view', 'menu', 'up', 'down', 'left', 'right']
const DPAD: MapInput[] = ['up', 'down', 'left', 'right']

/** What an input of the player's controller does on this page: its output's uses. */
function usesOf(input: MapInput, map: ControllerMap, ctx: ControlContext | null): { lines: string[]; tag?: string; off?: boolean } {
  const out = outputOf(map, input)
  const changed = map[input] !== undefined
  if (out === 'none') return { lines: [], off: changed }
  if (out.startsWith('key:') || out === 'guide') return { lines: [`Key ${outputLabel(out).replace(/^Key /, '')}`.replace('Key Guide', 'Guide')] }
  const lines = ctx?.actions[out as ControlKey] ?? []
  return { lines, tag: changed || PADDLES.includes(input) ? outputLabel(out) : undefined }
}

/**
 * The labels around the drawing. `all` (the map can change): every input, paddles included, each its own label;
 * otherwise only what does something, the D-pad as one label when its directions agree.
 */
export function buildCallouts(ctx: ControlContext | null, map: ControllerMap, all = false): Callout[] {
  const callouts: Callout[] = []
  const add = (id: string, u: { lines: string[]; tag?: string; off?: boolean }, input?: MapInput): void => {
    const [ax, ay, side, r] = ANCHORS[id]
    callouts.push({ id, side, ax, ay, r, via: VIA[id], input, badge: BADGE[id], lines: u.lines, tag: u.tag, off: u.off, changed: input ? map[input] !== undefined : false })
  }
  for (const stick of ['lstick', 'rstick'] as const) {
    const lines = ctx?.actions[stick]
    if (lines?.length) add(stick, { lines })
  }
  const pad = DPAD.map((d) => usesOf(d, map, ctx))
  // four directions doing one thing (untouched by the map) make one label
  const same = !all && pad.every((u) => !u.tag && u.lines.length && u.lines.join('|') === pad[0].lines.join('|')) && DPAD.every((d) => map[d] === undefined)
  for (const input of [...BUTTONS, ...PADDLES]) {
    if (same && DPAD.includes(input)) continue
    const u = usesOf(input, map, ctx)
    if (all || u.lines.length || map[input] !== undefined) add(input, u, input)
  }
  if (same) add('dpad', pad[0])
  return callouts
}

export const calloutHeight = (c: Callout): number => LINE.first + LINE.more * Math.max(c.tag ? 1 : 0, c.lines.length - 1)

/**
 * Label tops for one column's callouts (in the order given): each as near its button as it can be without
 * overlapping the one above, the stack then centered on the buttons and kept inside the column.
 */
export function placeColumn(items: Callout[], top = COL.top, bottom = COL.bottom): number[] {
  const h = items.map(calloutHeight)
  const y: number[] = []
  items.forEach((c, i) => {
    const want = exitY(c) - h[i] / 2
    y.push(i === 0 ? want : Math.max(want, y[i - 1] + h[i - 1] + LINE.gap))
  })
  if (!items.length) return y
  const stackTop = y[0]
  const stackBottom = y[y.length - 1] + h[h.length - 1]
  const anchors = (exitY(items[0]) + exitY(items[items.length - 1])) / 2
  let shift = anchors - (stackTop + stackBottom) / 2
  shift = Math.min(shift, bottom - stackBottom)
  shift = Math.max(shift, top - stackTop)
  const out = y.map((v) => v + shift)
  // still past the bottom (gaps left between labels near their buttons): pull labels up, closing those gaps
  for (let i = out.length - 1; i >= 0; i--) {
    const limit = i === out.length - 1 ? bottom - h[i] : out[i + 1] - LINE.gap - h[i]
    out[i] = Math.max(top, Math.min(out[i], limit))
  }
  return out
}

/** The callouts in each column, top to bottom, with their label tops. */
export function layout(callouts: Callout[]): { c: Callout; y: number }[] {
  const out: { c: Callout; y: number }[] = []
  for (const side of ['L', 'R'] as const) {
    // by button height; at one height, the button nearer the column first, so lines don't cross
    const col = callouts.filter((c) => c.side === side).sort((a, b) => exitY(a) - exitY(b) || (side === 'L' ? exitX(a) - exitX(b) : exitX(b) - exitX(a)))
      .map((c) => ({ ...c, lines: [...c.lines] }))
    // a crowded column keeps every button's main use and drops the busiest labels' further ones until it fits
    const tall = (): number => col.reduce((t, c) => t + calloutHeight(c), 0) + LINE.gap * Math.max(0, col.length - 1)
    while (tall() > COL.bottom - COL.top) {
      const busiest = col.reduce((m, c) => (c.lines.length > m.lines.length ? c : m), col[0])
      if (busiest.lines.length <= 1) break
      busiest.lines.pop()
    }
    placeColumn(col).forEach((y, i) => out.push({ c: col[i], y }))
  }
  return out
}

/** Where a callout's line leaves the drawing for its label: its last detour point, or the button itself */
const exitY = (c: Callout): number => (c.via ? c.via[c.via.length - 1][1] : c.ay)
const exitX = (c: Callout): number => (c.via ? c.via[c.via.length - 1][0] : c.ax)

/** A callout's line, button edge to label: through its detour points, if any */
export function linePoints(c: Callout, toX: number, toY: number): [number, number][] {
  const via = c.via ?? []
  const [nx, ny] = via[0] ?? [toX, toY]
  return [lineStart(c, nx, ny), ...via, [toX, toY]]
}

/** Where a callout's line starts: the button's edge, toward (toX, toY) */
export function lineStart(c: Callout, toX: number, toY: number): [number, number] {
  const dx = toX - c.ax
  const dy = toY - c.ay
  const len = Math.hypot(dx, dy) || 1
  return [c.ax + (dx / len) * c.r, c.ay + (dy / len) * c.r]
}

/** Text cut to fit a label */
export function fit(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`
}
