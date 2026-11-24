import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installKeyRepeatGuard, isSwallowedRepeat } from './keyRepeat'

const el = (tagName: string, isContentEditable = false): EventTarget => ({ tagName, isContentEditable }) as unknown as EventTarget

test('the first Enter / Escape always gets through', () => {
  for (const key of ['Enter', 'Escape']) assert.equal(isSwallowedRepeat({ key, repeat: false, target: el('BUTTON') }), false)
})

test('held Enter and Escape act once', () => {
  for (const key of ['Enter', 'Escape']) {
    for (const t of ['BUTTON', 'DIV', 'INPUT']) assert.equal(isSwallowedRepeat({ key, repeat: true, target: el(t) }), true, `${key} on ${t}`)
  }
})

test('a held Enter still types lines in a text area or editable text', () => {
  assert.equal(isSwallowedRepeat({ key: 'Enter', repeat: true, target: el('TEXTAREA') }), false)
  assert.equal(isSwallowedRepeat({ key: 'Enter', repeat: true, target: el('DIV', true) }), false)
  assert.equal(isSwallowedRepeat({ key: 'Escape', repeat: true, target: el('TEXTAREA') }), true)
})

test('other keys keep repeating (arrows scroll lists, Space turns pages)', () => {
  for (const key of ['ArrowDown', 'ArrowRight', ' ', 'PageDown', 'a']) assert.equal(isSwallowedRepeat({ key, repeat: true, target: el('DIV') }), false)
})

test('the guard stops a repeat before any other listener and cancels the default', () => {
  let listener: ((e: KeyboardEvent) => void) | null = null
  let opts: unknown = null
  installKeyRepeatGuard({ addEventListener: ((type: string, fn: (e: KeyboardEvent) => void, o: unknown) => { if (type === 'keydown') { listener = fn; opts = o } }) as Window['addEventListener'] })
  assert.deepEqual(opts, { capture: true })
  const fire = (key: string, repeat: boolean): { prevented: boolean; stopped: boolean } => {
    const r = { prevented: false, stopped: false }
    listener?.({ key, repeat, target: el('BUTTON'), preventDefault: () => { r.prevented = true }, stopImmediatePropagation: () => { r.stopped = true } } as unknown as KeyboardEvent)
    return r
  }
  assert.deepEqual(fire('Enter', false), { prevented: false, stopped: false })
  assert.deepEqual(fire('Enter', true), { prevented: true, stopped: true })
  assert.deepEqual(fire('ArrowDown', true), { prevented: false, stopped: false })
})
