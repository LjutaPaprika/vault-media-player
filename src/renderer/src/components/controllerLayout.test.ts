import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildCallouts, calloutHeight, COL, fit, layout, LINE, linePoints } from './controllerLayout'
import type { ControlContext } from '../../../main/gameControls'
import { FACE, PART } from './controllerShape'

const playing: ControlContext = { name: 'Playing', actions: {
  lstick: ['Move'], rstick: ['Camera'], a: ['Jump', 'Midair: double jump'], b: ['Interact'], x: ['Attack'], y: ['Look up'],
  lb: ['Swap hat'], rb: ['Center camera'], lt: ['Hat ability'], rt: ['Crouch', 'Midair: dive'], ls: ['Emote'], rs: ['Look behind'],
  view: ['Camera badge'], menu: ['Pause'], up: ['Hotkey'], down: ['Hotkey'], left: ['Hotkey'], right: ['Hotkey']
} }
const ids = (cs: { id: string }[]): string[] => cs.map((c) => c.id).sort()

test('viewing: each used button, one D-pad label when its directions agree, no idle paddles', () => {
  const cs = buildCallouts(playing, {})
  assert.deepEqual(ids(cs), ['a', 'b', 'dpad', 'lb', 'ls', 'lstick', 'lt', 'menu', 'rb', 'rs', 'rstick', 'rt', 'view', 'x', 'y'])
  assert.deepEqual(cs.find((c) => c.id === 'a')!.lines, ['Jump', 'Midair: double jump'])
  assert.equal(cs.find((c) => c.id === 'dpad')!.input, undefined, 'a merged D-pad label remaps nothing')
})

test('editing: every input gets a label to remap, paddles and unused buttons included', () => {
  const cs = buildCallouts({ name: 'Menus', actions: { a: ['Confirm'], lstick: ['Move'] } }, {}, true)
  assert.equal(cs.length, 21)
  assert.ok(!cs.some((c) => c.id === 'dpad'))
  assert.deepEqual(cs.find((c) => c.id === 'r4')!.lines, [])
  assert.equal(cs.find((c) => c.id === 'lstick')!.input, undefined, 'stick movement is not remapped')
  assert.equal(cs.find((c) => c.id === 'a')!.input, 'a')
})

test('the map moves uses: a remapped button shows its new uses and button, paddles theirs, cleared ones are off', () => {
  const cs = buildCallouts(playing, { a: 'b', r4: 'rt', l5: 'key:F5', x: 'none', up: 'a' })
  const get = (id: string) => cs.find((c) => c.id === id)!
  assert.deepEqual([get('a').lines, get('a').tag, get('a').changed], [['Interact'], 'B', true])
  assert.deepEqual([get('x').lines, get('x').off], [[], true])
  assert.ok(!cs.some((c) => c.id === 'dpad'), 'a moved direction splits the D-pad label')
  assert.deepEqual(get('up').lines, ['Jump', 'Midair: double jump'])
  assert.deepEqual([get('r4').lines, get('r4').tag], [['Crouch', 'Midair: dive'], 'RT'])
  assert.deepEqual([get('l5').lines, get('l5').tag], [['Key F5'], undefined])
  assert.equal(get('view').side, 'T', 'View and Menu are labelled above the drawing')
})

test('labels never overlap and stay inside their column, even with every input on three lines', () => {
  const full: ControlContext = { name: 'Full', actions: Object.fromEntries(Object.keys(playing.actions).map((k) => [k, ['one', 'two', 'three']])) }
  for (const [ctx, all] of [[playing, false], [playing, true], [full, true]] as const) {
    const placed = layout(buildCallouts(ctx, { up: 'b', r4: 'a', l4: 'x' }, all))
    for (const side of ['L', 'R']) {
      const col = placed.filter((p) => p.c.side === side)
      col.forEach((p, i) => {
        assert.ok(p.y >= COL.top - 0.001 && p.y + calloutHeight(p.c) <= COL.bottom + 0.001, `${p.c.id} inside (${p.y})`)
        assert.ok(p.c.lines.length >= Math.min(1, buildCallouts(ctx, { up: 'b', r4: 'a', l4: 'x' }, all).find((c) => c.id === p.c.id)!.lines.length), 'the main use always stays')
        if (i) assert.ok(p.y >= col[i - 1].y + calloutHeight(col[i - 1].c) + LINE.gap - 0.001, `${p.c.id} below ${col[i - 1].c.id}`)
      })
    }
  }
})

test('fit cuts long text with an ellipsis', () => {
  assert.equal(fit('short', 10), 'short')
  assert.equal(fit('a long line of text', 8), 'a long…')
})

test("X's line detours between Y and B instead of crossing B or Y", () => {
  const x = buildCallouts(playing, {}).find((c) => c.id === 'x')!
  for (const toY of [COL.top, 250, 340]) {
    const pts = linePoints(x, COL.right - 8, toY)
    assert.deepEqual(pts[1], PART.face.c, 'through the middle of the face buttons')
    for (const [bx, by] of [FACE.b, FACE.y]) {
      for (let i = 1; i < pts.length; i++) {
        const [[x1, y1], [x2, y2]] = [pts[i - 1], pts[i]]
        const t = Math.max(0, Math.min(1, ((bx - x1) * (x2 - x1) + (by - y1) * (y2 - y1)) / ((x2 - x1) ** 2 + (y2 - y1) ** 2)))
        assert.ok(Math.hypot(x1 + t * (x2 - x1) - bx, y1 + t * (y2 - y1) - by) > PART.face.r, `segment ${i} clears (${bx}, ${by}) toward y ${toY}`)
      }
    }
  }
})

test('every part a line points at is on the controller, inside the gap between the label columns', () => {
  for (const c of buildCallouts(playing, {}, true)) {
    assert.ok(c.ax - c.r > COL.left + 8 && c.ax + c.r < COL.right - 8, `${c.id} between the columns`)
    assert.ok(c.ay > COL.top && c.ay < COL.bottom, `${c.id} inside the drawing`)
  }
})
