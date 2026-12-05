// One page of a game's controls: an Xbox-layout controller (the layout games see through Vault Pad's add-on,
// with the back paddles dashed on the grips), a line from each input to a label saying what it does on this page.
// While the map can change, every label is a button: A (or a click) remaps it, X (or a right click) clears it.
// The controller's geometry is controllerShape.ts, the labels' places controllerLayout.ts, both in one 1280 x 640 space.

import { useState } from 'react'
import type { ControllerMap, MapInput } from '../../../main/controllerMap'
import type { ControlContext } from '../../../main/gameControls'
import { buildCallouts, COL, layout, linePoints, LINE, VIEW, type Callout } from './controllerLayout'
import { BODY, BUMPERS, FACE, PART, TRIGGERS } from './controllerShape'
import styles from './ControlsPanel.module.css'

const { ls, rs, dpad, face, view, menu, guide, share, paddles } = PART
const FACE_IDS: MapInput[] = ['y', 'x', 'b', 'a']

// The D-pad: a cross with softened corners, and each arm's outline (lit while its label has focus)
function crossPath(): string {
  const [cx, cy] = dpad.c
  const L = dpad.arm, W = dpad.half, k = 3
  const pts: [number, number][] = [[-W, -L], [W, -L], [W, -W], [L, -W], [L, W], [W, W], [W, L], [-W, L], [-W, W], [-L, W], [-L, -W], [-W, -W]]
  // the arm ends' corners rounded, the inner corners left sharp
  let d = ''
  pts.forEach(([x, y], i) => {
    const outer = Math.abs(x) === L || Math.abs(y) === L
    const [px, py] = pts[(i + 11) % 12]
    const [nx, ny] = pts[(i + 1) % 12]
    const toward = (ax: number, ay: number): [number, number] => {
      const dx = ax - x, dy = ay - y, l = Math.hypot(dx, dy)
      return [cx + x + (dx / l) * k, cy + y + (dy / l) * k]
    }
    if (!outer) { d += `${d ? ' L' : 'M'} ${cx + x} ${cy + y}`; return }
    const [ax, ay] = toward(px, py)
    const [bx, by] = toward(nx, ny)
    d += `${d ? ' L' : 'M'} ${ax} ${ay} Q ${cx + x} ${cy + y} ${bx} ${by}`
  })
  return `${d} Z`
}
const CROSS = crossPath()
const ARMS: [MapInput, number, number, number, number][] = (() => {
  const [cx, cy] = dpad.c
  const L = dpad.arm, W = dpad.half
  return [['up', cx - W, cy - L, 2 * W, L - W], ['down', cx - W, cy + W, 2 * W, L - W],
    ['left', cx - L, cy - W, L - W, 2 * W], ['right', cx + W, cy - W, L - W, 2 * W]]
})()

// The parts a label points at, lit while it has focus
const PARTS: Record<string, string[]> = {
  lstick: ['ls'], ls: ['ls'], rstick: ['rs'], rs: ['rs'], dpad: ['up', 'down', 'left', 'right']
}

interface Props {
  context: ControlContext | null
  map: ControllerMap
  editable: boolean
  /** the input waiting for its new button */
  capturing: MapInput | null
  onPick: (input: MapInput) => void
  onClear: (input: MapInput) => void
  /** label buttons, for focus after a change */
  register: (input: MapInput, el: HTMLButtonElement | null) => void
}

export default function ControllerDiagram({ context, map, editable, capturing, onPick, onClear, register }: Props): JSX.Element {
  const callouts = buildCallouts(context, map, editable)
  const [focus, setFocus] = useState<string | null>(null)
  const lit = new Set(focus ? (PARTS[focus] ?? [focus]) : capturing ? [capturing] : [])
  const used = new Set(callouts.filter((c) => c.lines.length).flatMap((c) => PARTS[c.id] ?? [c.id]))
  const part = (...ids: string[]): string =>
    `${styles.part} ${ids.some((i) => used.has(i)) ? styles.partUsed : ''} ${ids.some((i) => lit.has(i)) ? styles.partLit : ''}`
  const placed = layout(callouts)
  const top = callouts.filter((c) => c.side === 'T')

  const label = (c: Callout, style: React.CSSProperties, extra: string): JSX.Element => {
    const waiting = !!c.input && capturing === c.input
    const main = waiting ? 'Press a button or key' : c.lines[0] ?? (c.off ? 'Off' : '—')
    const cls = `${styles.label} ${extra} ${c.side === 'L' ? styles.labelL : c.side === 'R' ? styles.labelR : ''} ` +
      `${!c.lines.length && !waiting ? styles.labelIdle : ''} ${c.changed ? styles.labelChanged : ''} ${waiting ? styles.labelWaiting : ''}`
    const body = (
      <>
        <span className={styles.badge}>
          {c.badge}
          {c.tag && !waiting && <span className={styles.tagLine}>as {c.tag}</span>}
        </span>
        <span className={styles.uses}>
          <span className={styles.main}>{main}</span>
          {!waiting && c.lines.slice(1).map((l, i) => <span key={i} className={styles.more}>{l}</span>)}
        </span>
      </>
    )
    if (!editable || !c.input) return <div key={c.id} className={cls} style={style}>{body}</div>
    const input = c.input
    return (
      <button
        key={c.id}
        ref={(el) => register(input, el)}
        type="button"
        data-input={input}
        className={cls}
        style={style}
        onFocus={() => setFocus(c.id)}
        onBlur={() => setFocus((f) => (f === c.id ? null : f))}
        onMouseEnter={() => setFocus(c.id)}
        onMouseLeave={() => setFocus((f) => (f === c.id ? null : f))}
        onClick={() => onPick(input)}
        onContextMenu={(e) => { e.preventDefault(); onClear(input) }}
      >
        {body}
      </button>
    )
  }

  const u = (n: number): string => `calc(${n} * var(--u))`

  return (
    <div className={styles.canvas}>
      <svg className={styles.drawing} viewBox={`0 0 ${VIEW.w} ${VIEW.h}`} aria-hidden="true">

        {/* line work: triggers behind the body, bumpers over its shoulders */}
        <g className={part('lt')}><path d={TRIGGERS.lt} className={styles.shoulder} /></g>
        <g className={part('rt')}><path d={TRIGGERS.rt} className={styles.shoulder} /></g>
        <path d={BODY} className={styles.body} />
        <g className={part('lb')}><path d={BUMPERS.lb} className={styles.shoulder} /></g>
        <g className={part('rb')}><path d={BUMPERS.rb} className={styles.shoulder} /></g>

        {/* back paddles, seen through the grips */}
        {(Object.entries(paddles) as [MapInput, typeof paddles.l4][]).map(([id, { c: [x, y], rx, ry, tilt }]) => (
          <ellipse key={id} className={`${part(id)} ${styles.paddle}`} cx={x} cy={y} rx={rx} ry={ry} transform={`rotate(${tilt} ${x} ${y})`} />
        ))}

        {([['ls', ls], ['rs', rs]] as const).map(([id, { c: [x, y], r, well }]) => (
          <g key={id} className={part(id, id === 'ls' ? 'lstick' : 'rstick')}>
            <circle cx={x} cy={y} r={well} className={styles.stickWell} />
            <circle cx={x} cy={y} r={r * 0.62} className={styles.stickCap} />
          </g>
        ))}

        <circle cx={dpad.c[0]} cy={dpad.c[1]} r={dpad.r} className={styles.recess} />
        <g className={part('up', 'down', 'left', 'right')}>
          <path className={styles.dpad} d={CROSS} />
        </g>
        {ARMS.map(([id, x, y, w, h]) => (
          <rect key={id} x={x} y={y} width={w} height={h} rx={3} className={`${styles.armLit} ${lit.has(id) ? styles.armLitOn : ''}`} />
        ))}

        <g className={part('view')}>
          <circle cx={view.c[0]} cy={view.c[1]} r={view.r} className={styles.smallBtn} />
          <rect x={view.c[0] - 5} y={view.c[1] - 4.5} width={6.5} height={5.5} rx={1} className={styles.icon} />
          <rect x={view.c[0] - 1.5} y={view.c[1] - 1} width={6.5} height={5.5} rx={1} className={styles.icon} />
        </g>
        <g className={part('menu')}>
          <circle cx={menu.c[0]} cy={menu.c[1]} r={menu.r} className={styles.smallBtn} />
          <path d={`M ${menu.c[0] - 5} ${menu.c[1] - 3.5} h 10 M ${menu.c[0] - 5} ${menu.c[1]} h 10 M ${menu.c[0] - 5} ${menu.c[1] + 3.5} h 10`} className={styles.icon} />
        </g>
        <rect x={share.c[0] - share.w / 2} y={share.c[1] - share.h / 2} width={share.w} height={share.h} rx={share.h / 2} className={styles.smallBtn} />
        <circle cx={guide.c[0]} cy={guide.c[1]} r={guide.r} className={styles.guide} />
        <circle cx={guide.c[0]} cy={guide.c[1]} r={guide.r * 0.6} className={styles.guideRing} />

        {FACE_IDS.map((id) => {
          const [x, y] = FACE[id as keyof typeof FACE]
          return (
            <g key={id} className={part(id)}>
              <circle cx={x} cy={y} r={face.r} className={styles.face} />
              <text x={x} y={y + 5} textAnchor="middle" className={styles.faceLetter}>{id.toUpperCase()}</text>
            </g>
          )
        })}

        {/* leader lines */}
        {placed.map(({ c, y }) => {
          const end = c.side === 'L' ? COL.left + 8 : COL.right - 8
          const mid = y + LINE.first / 2
          const pts = linePoints(c, end, mid)
          const on = (c.input && lit.has(c.input)) || focus === c.id
          return (
            <g key={c.id} className={`${styles.leader} ${on ? styles.leaderOn : ''} ${c.lines.length ? '' : styles.leaderIdle}`}>
              <polyline points={pts.map((p) => p.join(',')).join(' ')} />
              <circle cx={pts[0][0]} cy={pts[0][1]} r={3} />
            </g>
          )
        })}
        {top.map((c) => {
          const x = c.id === 'view' ? c.ax - 10 : c.ax + 10
          const on = (c.input && lit.has(c.input)) || focus === c.id
          return (
            <g key={c.id} className={`${styles.leader} ${on ? styles.leaderOn : ''} ${c.lines.length ? '' : styles.leaderIdle}`}>
              <polyline points={`${c.ax},${c.ay - c.r} ${c.ax},${TOP_Y} ${x},${TOP_Y}`} />
              <circle cx={c.ax} cy={c.ay - c.r} r={3} />
            </g>
          )
        })}
      </svg>

      {placed.map(({ c, y }) => label(c, c.side === 'L'
        ? { right: u(VIEW.w - COL.left), top: u(y), width: u(LABEL_W) }
        : { left: u(COL.right), top: u(y), width: u(LABEL_W) }, ''))}
      {top.map((c) => label(c, c.id === 'view'
        ? { right: u(VIEW.w - (c.ax - 14)), top: u(TOP_Y - 46), width: u(TOP_W) }
        : { left: u(c.ax + 14), top: u(TOP_Y - 46), width: u(TOP_W) }, c.id === 'view' ? styles.labelTopL : styles.labelTopR))}
    </div>
  )
}

const LABEL_W = 352
/** View's and Menu's labels: wide enough for a short use, clear of the columns */
const TOP_W = 200
/** Where View's and Menu's lines turn toward their labels */
const TOP_Y = 104
