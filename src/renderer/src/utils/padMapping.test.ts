import { test } from 'node:test'
import assert from 'node:assert/strict'
import { faceOrder, toStandard, TRIGGER_PRESS } from './padMapping'
import { installPadBridge } from './padBridge'

const XBOX = [1, 2, 3, 4] as [number, number, number, number]       // A B X Y at south east west north
const NINTENDO = [2, 1, 4, 3] as [number, number, number, number]   // B A Y X
const PLAYSTATION = [5, 6, 7, 8] as [number, number, number, number] // Cross Circle Square Triangle
const rest = { buttons: 0, sticks: [0, 0, 0, 0] as [number, number, number, number], triggers: [0, 0] as [number, number] }
const pressedIdx = (labels: [number, number, number, number], sdlButton: number): number[] =>
  toStandard({ labels }, { ...rest, buttons: 1 << sdlButton }).buttons.flatMap((b, i) => (b.pressed ? [i] : []))

test('face buttons go by label: the button marked A is A, wherever it sits', () => {
  // SDL south = 0, east = 1
  assert.deepEqual(pressedIdx(XBOX, 0), [0])
  assert.deepEqual(pressedIdx(NINTENDO, 1), [0], 'Nintendo A sits east')
  assert.deepEqual(pressedIdx(NINTENDO, 0), [1], 'Nintendo B sits south')
  assert.deepEqual(pressedIdx(NINTENDO, 3), [2], 'Nintendo X sits north')
  assert.deepEqual(pressedIdx(PLAYSTATION, 0), [0], 'Cross is A')
  assert.deepEqual(pressedIdx(PLAYSTATION, 3), [3], 'Triangle is Y')
})

test('unknown or contradictory labels fall back to position', () => {
  assert.deepEqual(faceOrder([0, 0, 0, 0]), [0, 1, 2, 3])
  assert.deepEqual(faceOrder([1, 1, 3, 4]), [0, 1, 2, 3])
  assert.deepEqual(faceOrder([9, 2, 3, 4]), [0, 1, 2, 3])
})

test('every other button lands where the browser layout puts it', () => {
  // SDL: back 4, guide 5, start 6, lstick 7, rstick 8, lb 9, rb 10, up 11, down 12, left 13, right 14
  const expect: [number, number][] = [[4, 8], [5, 16], [6, 9], [7, 10], [8, 11], [9, 4], [10, 5], [11, 12], [12, 13], [13, 14], [14, 15]]
  for (const [sdl, std] of expect) assert.deepEqual(pressedIdx(XBOX, sdl), [std], `SDL button ${sdl}`)
  // extra buttons (paddles, touchpad, a Steam Controller's touch sensor at bit 25) press nothing
  for (const sdl of [15, 16, 20, 25]) assert.deepEqual(pressedIdx(XBOX, sdl), [], `SDL button ${sdl}`)
})

test('triggers are analog, pressed past the threshold', () => {
  const s = (lt: number, rt: number) => toStandard({ labels: XBOX }, { ...rest, triggers: [lt, rt] })
  assert.equal(s(0, 0).buttons[6].pressed, false)
  const light = Math.floor(32767 * TRIGGER_PRESS) - 1
  assert.equal(s(light, 0).buttons[6].pressed, false)
  assert.ok(s(light, 0).buttons[6].value > 0)
  assert.equal(s(32767, 16384).buttons[6].pressed, true)
  assert.equal(s(32767, 16384).buttons[7].pressed, true)
  assert.ok(Math.abs(s(0, 16384).buttons[7].value - 0.5) < 0.01)
})

test('sticks scale to -1..1 with down positive, as browsers report them', () => {
  const axes = toStandard({ labels: XBOX }, { ...rest, sticks: [32767, -32768, 0, 16384] }).axes
  assert.deepEqual(axes.map((a) => Math.round(a * 100) / 100), [1, -1, 0, 0.5])
})

test('the bridge answers with the helper\'s pads while it runs, the browser\'s own list otherwise', async () => {
  let push: ((ev: VaultPadEvent) => void) | null = null
  const nativePad = { id: 'native' } as Gamepad
  const nav = { getGamepads: () => [nativePad] } as unknown as Navigator
  installPadBridge({
    snapshot: async () => ({ running: false, sdl: null, pads: [] }),
    onEvent: (cb) => { push = cb; return () => {} }
  }, nav)
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(nav.getGamepads()[0], nativePad, 'helper not running yet: native list')

  push!({ e: 'hello', protocol: 1, sdl: '3.4.20' })
  assert.deepEqual(nav.getGamepads(), [null, null, null, null], 'helper running with nothing connected: no native pads mixed in')
  push!({ e: 'add', pad: { id: 1, name: 'Steam Controller', type: 12, vendor: 0x28de, product: 0x1304, labels: XBOX } })
  push!({ e: 's', state: { id: 1, buttons: 1, sticks: [0, 32767, 0, 0], triggers: [0, 0] } })
  const gp = nav.getGamepads()[0]!
  assert.equal(gp.id, 'Steam Controller (Vault Pad 28de:1304)')
  assert.equal(gp.mapping, 'standard')
  assert.equal(gp.index, 0)
  assert.equal(gp.buttons[0].pressed, true)
  assert.equal(gp.axes[1], 1)

  push!({ e: 'stopped' })
  assert.equal(nav.getGamepads()[0], nativePad, 'helper stopped: back to the native list')
})
