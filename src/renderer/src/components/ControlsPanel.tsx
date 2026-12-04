// A game's controls: each of your controller's inputs and what it does in this game (main/controllerMap.ts),
// changed by pressing the button or key it should become. Vault Pad's XInput add-on applies the map when the
// game starts. Slides in from the right over the launch window.

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePadBack, usePadCapture, usePadIntercept } from '../nav/hooks'
import {
  MAP_INPUTS, PADDLES, heldInputs, inputLabel, isMappableKey, outputLabel, outputOf, setInput,
  type ControllerMap, type MapInput
} from '../../../main/controllerMap'
import { applyPadEvent, emptySnapshot, type PadEvent, type PadSnapshot } from '../../../main/padProtocol'
import styles from './ControlsPanel.module.css'

/** How long a row waits for a press before giving up */
const CAPTURE_MS = 6000

const GROUPS: MapInput[][] = [
  ['a', 'b', 'x', 'y'],
  ['lb', 'rb', 'lt', 'rt'],
  ['ls', 'rs', 'view', 'menu'],
  ['up', 'down', 'left', 'right'],
  ['l4', 'l5', 'r4', 'r5']
]

/** The inputs held right now on any controller Vault Pad reads. */
function heldNow(snap: PadSnapshot): Map<number, Set<MapInput>> {
  const out = new Map<number, Set<MapInput>>()
  for (const p of snap.pads) out.set(p.info.id, heldInputs(p.state.buttons, p.state.triggers, p.info.labels))
  return out
}

/**
 * Waits for the next press: a controller input (Vault Pad's helper, paddles included) or a keyboard key.
 * Inputs already held when it starts count only once they are let go and pressed again.
 */
function useCapture(active: boolean, onPress: (out: string) => void, onTimeout: () => void): void {
  const press = useRef(onPress)
  press.current = onPress
  const timeout = useRef(onTimeout)
  timeout.current = onTimeout
  usePadCapture(active)

  useEffect(() => {
    if (!active) return
    let done = false
    let snap: PadSnapshot = emptySnapshot()
    let base: Map<number, Set<MapInput>> | null = null
    const finish = (out: string): void => { if (!done) { done = true; press.current(out) } }

    const look = (): void => {
      const now = heldNow(snap)
      if (!base) { base = now; return }
      for (const [id, held] of now) {
        const before = base.get(id) ?? new Set<MapInput>()
        const fresh = [...held].find((i) => !before.has(i))
        // released since the start: may count as a new press later
        base.set(id, new Set([...before].filter((i) => held.has(i))))
        if (fresh) { finish(fresh); return }
      }
    }
    const off = window.api.pad.onEvent((ev) => {
      if ((ev as { e?: string }).e === 'stopped') { snap = emptySnapshot(); return }
      applyPadEvent(snap, ev as PadEvent)
      if ((ev as PadEvent).e === 's') look()
    })
    void window.api.pad.snapshot().then((s) => { snap = s as PadSnapshot; look() }).catch(() => { base = new Map() })

    const onKey = (e: KeyboardEvent): void => {
      if (e.repeat) return
      e.preventDefault()
      e.stopImmediatePropagation()
      if (isMappableKey(e.code)) finish(`key:${e.code}`)
    }
    window.addEventListener('keydown', onKey, { capture: true })
    const timer = setTimeout(() => { if (!done) { done = true; timeout.current() } }, CAPTURE_MS)
    return () => { off(); window.removeEventListener('keydown', onKey, { capture: true }); clearTimeout(timer) }
  }, [active])
}

interface Props {
  title: string
  map: ControllerMap
  onChange: (map: ControllerMap) => void
  onClose: () => void
}

export default function ControlsPanel({ title, map, onChange, onClose }: Props): JSX.Element {
  const [capturing, setCapturing] = useState<MapInput | null>(null)
  const rows = useRef(new Map<MapInput, HTMLButtonElement>())

  const assign = useCallback((input: MapInput, pressed: string) => {
    // a paddle is no Xbox output: pressing the row's own paddle (or another) leaves it doing nothing
    const out = (PADDLES as readonly string[]).includes(pressed) ? 'none' : pressed
    onChange(setInput(map, input, out))
    setCapturing(null)
    rows.current.get(input)?.focus()
  }, [map, onChange])

  useCapture(capturing !== null, (out) => { if (capturing) assign(capturing, out) }, () => setCapturing(null))

  // B closes the panel (not the launch window behind it); X clears the highlighted row
  usePadBack(onClose, capturing === null)
  usePadIntercept((p, focused) => {
    if (p !== 'x') return false
    const input = focused?.getAttribute('data-input') as MapInput | null
    if (input) onChange(setInput(map, input, 'none'))
    return true
  }, capturing === null)

  useEffect(() => {
    if (capturing) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [capturing, onClose])

  const changed = MAP_INPUTS.filter((i) => map[i] !== undefined).length

  return createPortal(
    <div className={styles.backdrop} data-pad-scope onClick={() => { if (!capturing) onClose() }}>
      <aside className={styles.panel} onClick={(e) => e.stopPropagation()} aria-label={`Controls: ${title}`}>
        <header className={styles.head}>
          <span className={styles.heading}>Controls</span>
          <span className={styles.game}>{title}</span>
        </header>
        <div className={styles.list}>
          {GROUPS.map((group, g) => (
            <div key={g} className={styles.group}>
              {group.map((input, i) => {
                const out = outputOf(map, input)
                const isChanged = map[input] !== undefined
                const waiting = capturing === input
                return (
                  <button
                    key={input}
                    ref={(el) => { if (el) rows.current.set(input, el); else rows.current.delete(input) }}
                    type="button"
                    data-input={input}
                    className={`${styles.row} ${waiting ? styles.rowWaiting : ''}`}
                    autoFocus={g === 0 && i === 0}
                    onClick={() => setCapturing(input)}
                    onContextMenu={(e) => { e.preventDefault(); onChange(setInput(map, input, 'none')) }}
                  >
                    <span className={styles.input}>{inputLabel(input)}</span>
                    <span className={`${styles.output} ${isChanged ? styles.outputChanged : ''} ${out === 'none' ? styles.outputNone : ''}`}>
                      {waiting ? 'Press a button or key' : outputLabel(out)}
                    </span>
                  </button>
                )
              })}
            </div>
          ))}
        </div>
        <footer className={styles.foot}>
          <span className={styles.hints}>A change · X clear · B back</span>
          <button type="button" className={styles.reset} disabled={changed === 0 || capturing !== null} onClick={() => onChange({})}>
            Reset
          </button>
        </footer>
      </aside>
    </div>,
    document.body
  )
}
