// The controls panel's controller, as geometry: an Xbox-layout pad seen from above, its proportions taken from a
// top-down photo of a real one. Worked out in "units" (1000 = the body's width, origin at the body's top center)
// and placed on the panel's 1280 x 640 drawing. ControllerDiagram draws it; controllerLayout points lines at it.

type Pt = [number, number]
type Seg = [Pt, Pt, Pt]

const S = 0.48            // drawing units per unit
const VY = 0.95           // the photo's tilt, taken out of the height
const OX = 640
const OY = 163

/** A point in units, on the drawing */
export const at = (x: number, y: number): Pt => [r1(OX + x * S), r1(OY + y * VY * S)]
/** A length in units, on the drawing */
export const len = (n: number): number => r1(n * S)
const r1 = (n: number): number => Math.round(n * 10) / 10
const p = ([x, y]: Pt): string => at(x, y).join(' ')
const mx = ([x, y]: Pt): Pt => [-x, y]
const curve = (s: Seg): string => ` C ${p(s[0])}, ${p(s[1])}, ${p(s[2])}`

// The body's right half, top center round to bottom center; the left half is its mirror
const HALF: Seg[] = [
  [[70, 0], [150, 0], [210, 3]],
  [[300, 7], [372, 42], [402, 104]],      // shoulder
  [[432, 172], [476, 330], [491, 452]],   // the side, flaring toward the grip
  [[503, 560], [500, 632], [466, 674]],   // grip
  [[434, 712], [370, 716], [338, 672]],   // grip tip
  [[306, 624], [290, 562], [238, 538]],   // inner edge
  [[188, 520], [100, 522], [0, 522]]      // between the grips
]

function bodyPath(): string {
  let d = `M ${p([0, 0])}`
  for (const s of HALF) d += curve(s)
  for (let i = HALF.length - 1; i >= 0; i--) {
    const [a, b] = HALF[i]
    d += curve([mx(b), mx(a), mx(i === 0 ? [0, 0] : HALF[i - 1][2])])
  }
  return `${d} Z`
}

/** A closed outline on the right, or its mirror on the left */
function outline(start: Pt, segs: Seg[], left: boolean): string {
  const f = left ? mx : (q: Pt): Pt => q
  return `M ${p(f(start))}${segs.map((s) => curve([f(s[0]), f(s[1]), f(s[2])])).join('')} Z`
}

// The bumper: a band over the shoulder, tapering at both ends, its outer edge the body's
const BUMPER: [Pt, Seg[]] = [[128, 0.5], [
  [[150, 0], [180, 1], [210, 3]],
  [[300, 7], [372, 42], [402, 104]],
  [[410, 122], [414, 136], [416, 148]],
  [[398, 136], [366, 72], [300, 48]],
  [[250, 32], [190, 26], [128, 0.5]]
]]
// The trigger: behind the shoulder, peeking over the bumper
const TRIGGER: [Pt, Seg[]] = [[194, 14], [
  [[204, -6], [238, -14], [278, -14]],
  [[320, -14], [352, 2], [364, 44]],
  [[300, 40], [240, 30], [194, 14]]
]]

export const BODY = bodyPath()
export const BUMPERS = { lb: outline(...BUMPER, true), rb: outline(...BUMPER, false) }
export const TRIGGERS = { lt: outline(...TRIGGER, true), rt: outline(...TRIGGER, false) }

const FACE_C: Pt = [282, 186]
const FACE_OFF = 68
/** Center and radius of each part a label can point at, on the drawing */
export const PART = {
  ls: { c: at(-282, 186), r: len(70), well: len(80) },
  rs: { c: at(150, 362), r: len(70), well: len(80) },
  dpad: { c: at(-150, 362), r: len(84), arm: len(70), half: len(25) },
  face: { c: at(...FACE_C), off: len(FACE_OFF), r: len(34) },
  view: { c: at(-82, 186), r: len(24) },
  menu: { c: at(82, 186), r: len(24) },
  guide: { c: at(0, 78), r: len(42) },
  share: { c: at(0, 246), w: len(56), h: len(26) },
  // the back paddles, seen through the grips: on the grips' inner halves, where the middle fingers rest, slanted
  // along the grip (the upper pair nearer the middle). Center, half sizes, tilt.
  paddles: {
    l4: { c: at(-316, 486), rx: len(14), ry: len(44), tilt: 24 },
    l5: { c: at(-356, 596), rx: len(14), ry: len(44), tilt: 20 },
    r4: { c: at(316, 486), rx: len(14), ry: len(44), tilt: -24 },
    r5: { c: at(356, 596), rx: len(14), ry: len(44), tilt: -20 }
  },
  // where lines meet the shoulder buttons
  lt: at(-282, -6), rt: at(282, -6), lb: at(-352, 66), rb: at(352, 66)
}

/** The face buttons' centers, on the drawing */
export const FACE: Record<'a' | 'b' | 'x' | 'y', Pt> = {
  y: at(FACE_C[0], FACE_C[1] - FACE_OFF / VY),
  x: at(FACE_C[0] - FACE_OFF, FACE_C[1]),
  b: at(FACE_C[0] + FACE_OFF, FACE_C[1]),
  a: at(FACE_C[0], FACE_C[1] + FACE_OFF / VY)
}
