import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyPadEvent, emptySnapshot, parsePadLine, readTrackpadSettings, TRACKPAD_DEFAULTS, trackpadConfigLine } from './padProtocol'

test('reads every kind of line the helper writes', () => {
  assert.deepEqual(parsePadLine('hello 1 3.4.20'), { e: 'hello', protocol: 1, sdl: '3.4.20' })
  // the user's own Steam Controller, as the helper reported it
  assert.deepEqual(parsePadLine('add 1 12 28de 1304 1234 Steam Controller'), {
    e: 'add', pad: { id: 1, name: 'Steam Controller', type: 12, vendor: 0x28de, product: 0x1304, labels: [1, 2, 3, 4] }
  })
  assert.deepEqual(parsePadLine('del 7'), { e: 'del', id: 7 })
  assert.deepEqual(parsePadLine('s 1 2000001 0 -564 32767 -32768 0 32767\r\n'), {
    e: 's', state: { id: 1, buttons: 0x2000001, sticks: [0, -564, 32767, -32768], triggers: [0, 32767] }
  })
})

test('names keep their spaces; high button bits stay positive', () => {
  assert.equal((parsePadLine('add 3 7 057e 2009 2143 Nintendo Switch Pro Controller') as { pad: { name: string } }).pad.name, 'Nintendo Switch Pro Controller')
  const s = parsePadLine('s 1 80000000 0 0 0 0 0 0') as { state: { buttons: number } }
  assert.equal(s.state.buttons, 0x80000000)
})

test('anything malformed is ignored, not half-read', () => {
  for (const bad of ['', 'hello', 'hello x 3', 'add 1 12 zz 1304 1234 X', 'add 1 12 28de 1304 12 X', 'del', 'del x',
    's 1 0 0 0 0 0 0', 's 1 0 0 0 0 0 0 0 0', 's 1 zz 0 0 0 0 0 0', 's 1 0 0 a 0 0 0 0', 'SDL error: something']) {
    assert.equal(parsePadLine(bad), null, bad)
  }
})

test('the snapshot follows controllers coming and going, in connection order', () => {
  const snap = emptySnapshot()
  for (const line of ['hello 1 3.4.20', 'add 1 12 28de 1304 1234 Steam Controller', 'add 2 3 045e 0b12 1234 Xbox Series X Controller',
    's 2 1 0 0 0 0 0 0', 's 9 1 0 0 0 0 0 0']) applyPadEvent(snap, parsePadLine(line)!)
  assert.equal(snap.running, true)
  assert.deepEqual(snap.pads.map((p) => p.info.name), ['Steam Controller', 'Xbox Series X Controller'])
  assert.equal(snap.pads[1].state.buttons, 1)
  assert.equal(snap.pads[0].state.buttons, 0, 'a state line for an unknown pad changes nothing')
  applyPadEvent(snap, parsePadLine('del 1')!)
  assert.deepEqual(snap.pads.map((p) => p.info.id), [2])
  // a restarted helper starts from nothing
  applyPadEvent(snap, parsePadLine('hello 1 3.4.20')!)
  assert.deepEqual(snap.pads, [])
})

test('trackpad settings: stored JSON is read safely, defaults fill the gaps', () => {
  assert.deepEqual(readTrackpadSettings(null), TRACKPAD_DEFAULTS)
  assert.deepEqual(readTrackpadSettings('not json'), TRACKPAD_DEFAULTS)
  assert.deepEqual(readTrackpadSettings('{"haptics":0}'), { mouse: true, haptics: 0, speed: 100 })
  assert.deepEqual(readTrackpadSettings('{"mouse":false,"haptics":3,"speed":140}'), { mouse: false, haptics: 3, speed: 140 })
  assert.deepEqual(readTrackpadSettings('{"haptics":7,"speed":9999,"mouse":"yes"}'), { mouse: true, haptics: 2, speed: 400 })
  assert.deepEqual(readTrackpadSettings('{"speed":-5}').speed, 25)
  assert.deepEqual(readTrackpadSettings('[1,2]'), TRACKPAD_DEFAULTS)
})

test('trackpad settings become the helper\'s cfg line', () => {
  assert.equal(trackpadConfigLine(TRACKPAD_DEFAULTS), 'cfg 2 100 1\n')
  assert.equal(trackpadConfigLine({ mouse: false, haptics: 0, speed: 70.4 }), 'cfg 0 70 0\n')
})
