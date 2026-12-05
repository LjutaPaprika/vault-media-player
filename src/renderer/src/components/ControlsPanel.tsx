// A game's controls, over the launch window: a page per context the game lists (main/gameControls.ts), each a
// controller with what every input does there (ControllerDiagram). While Vault Pad's add-on is on, each label also
// remaps its input: choose it, then press the button or key it should become (main/controllerMap.ts); the map is
// the game's, so it shows on every page. The add-on applies it when the game starts. LB/RB turn the pages.

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePadBack, usePadCapture, usePadIntercept } from '../nav/hooks'
import {
  MAP_INPUTS, PADDLES, heldInputs, isMappableKey, setInput, type ControllerMap, type MapInput
} from '../../../main/controllerMap'
import { applyPadEvent, emptySnapshot, type PadEvent, type PadSnapshot } from '../../../main/padProtocol'
import type { GameControls } from '../../../main/gameControls'
import ControllerDiagram from './ControllerDiagram'
import styles from './ControlsPanel.module.css'

/** How long a row waits for a press before giving up */
const CAPTURE_MS = 6000
/** The fade-out's length (ControlsPanel.module.css, .closing) */
const CLOSE_MS = 140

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
  /** what the buttons do in this game, page by page (game.json "controls"), if known */
  controls: GameControls | null
  /** the add-on is on for this game, so the map can change */
  editable: boolean
  onChange: (map: ControllerMap) => void
  onClose: () => void
}

export default function ControlsPanel({ title, map, controls, editable, onChange, onClose }: Props): JSX.Element {
  const [capturing, setCapturing] = useState<MapInput | null>(null)
  const labels = useRef(new Map<MapInput, HTMLButtonElement>())
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  const pages = controls?.contexts ?? [null]
  const [page, setPage] = useState(0)
  // the panel itself holds focus until a move: nothing is highlighted when it opens
  const panel = useRef<HTMLElement>(null)
  const resting = (): boolean => document.activeElement === panel.current

  // closing fades out first, then tells the launch window
  const [closing, setClosing] = useState(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout>>()
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const close = useCallback(() => {
    if (closeTimer.current) return
    setClosing(true)
    closeTimer.current = setTimeout(() => onCloseRef.current(), CLOSE_MS)
  }, [])
  useEffect(() => () => clearTimeout(closeTimer.current), [])

  const register = useCallback((input: MapInput, el: HTMLButtonElement | null) => {
    if (el) labels.current.set(input, el)
    else labels.current.delete(input)
  }, [])

  const turn = useCallback((to: number) => {
    const next = Math.max(0, Math.min(pages.length - 1, to))
    if (next === page) return
    // keep the focused input's label focused on the new page; otherwise the page's tab
    const input = document.activeElement?.getAttribute('data-input') as MapInput | null
    setPage(next)
    // nothing highlighted yet: turning pages doesn't bring the highlight up
    if (resting()) return
    requestAnimationFrame(() => (input && labels.current.get(input)) ? labels.current.get(input)!.focus() : tabs.current[next]?.focus())
  }, [pages.length, page])

  const assign = useCallback((input: MapInput, pressed: string) => {
    // a paddle is no Xbox output: pressing the label's own paddle (or another) leaves it doing nothing
    const out = (PADDLES as readonly string[]).includes(pressed) ? 'none' : pressed
    onChange(setInput(map, input, out))
    setCapturing(null)
    labels.current.get(input)?.focus()
  }, [map, onChange])

  const clear = useCallback((input: MapInput) => onChange(setInput(map, input, 'none')), [map, onChange])

  useCapture(capturing !== null, (out) => { if (capturing) assign(capturing, out) }, () => {
    const input = capturing
    setCapturing(null)
    if (input) labels.current.get(input)?.focus()
  })

  // B closes the panel (not the launch window behind it); LB/RB turn pages; X clears the highlighted label.
  // While nothing is highlighted, the first move highlights where the panel starts (A when editing, else the page's
  // tab) and A does nothing.
  usePadBack(close, capturing === null)
  usePadIntercept((p, focused) => {
    if (p === 'lb' || p === 'rb') { turn(page + (p === 'rb' ? 1 : -1)); return true }
    if (focused && focused === panel.current) {
      if (p === 'up' || p === 'down' || p === 'left' || p === 'right') (editable ? labels.current.get('a') : tabs.current[page])?.focus()
      return p !== 'back'
    }
    if (p !== 'x' || !editable) return false
    const input = focused?.getAttribute('data-input') as MapInput | null
    if (input) clear(input)
    return true
  }, capturing === null)

  useEffect(() => {
    if (capturing) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') { e.stopImmediatePropagation(); close(); return }
      // Q/E or PageUp/PageDown turn pages from the keyboard
      const dir = e.code === 'KeyE' || e.code === 'PageDown' ? 1 : e.code === 'KeyQ' || e.code === 'PageUp' ? -1 : 0
      if (dir) { e.preventDefault(); e.stopImmediatePropagation(); turn(page + dir) }
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [capturing, close, page, turn])

  // open with nothing highlighted: focus rests on the panel itself
  useEffect(() => {
    requestAnimationFrame(() => panel.current?.focus())
  }, [])

  const changed = MAP_INPUTS.filter((i) => map[i] !== undefined).length
  const hints = [editable && 'A change · X clear', pages.length > 1 && 'LB RB pages', 'B back'].filter(Boolean).join(' · ')

  return createPortal(
    <div className={`${styles.backdrop} ${closing ? styles.backdropClosing : ''}`} data-pad-scope onClick={() => { if (!capturing) close() }}>
      <section ref={panel} tabIndex={-1} data-pad data-pad-own-ring className={`${styles.panel} ${closing ? styles.closing : ''}`}
        onClick={(e) => e.stopPropagation()} aria-label={`Controls: ${title}`}>
        <header className={styles.head}>
          <div className={styles.titles}>
            <span className={styles.heading}>Controls</span>
            <span className={styles.game}>{title}</span>
          </div>
          {pages.length > 1 && (
            <div className={styles.tabs} role="tablist">
              <span className={styles.shoulder}>LB</span>
              {pages.map((ctx, i) => (
                <button key={i} ref={(el) => { tabs.current[i] = el }} type="button" role="tab" aria-selected={i === page}
                  className={`${styles.tab} ${i === page ? styles.tabOn : ''}`}
                  onClick={() => turn(i)} disabled={capturing !== null}>
                  {ctx?.name}
                </button>
              ))}
              <span className={styles.shoulder}>RB</span>
            </div>
          )}
        </header>
        <div className={styles.stage}>
          <ControllerDiagram context={pages[page]} map={map} editable={editable} capturing={capturing}
            onPick={setCapturing} onClear={clear} register={register} />
        </div>
        <footer className={styles.foot}>
          <span className={styles.hints}>{capturing ? 'Press a button or key · wait to cancel' : hints}</span>
          {editable && (
            <button type="button" className={styles.reset} disabled={changed === 0 || capturing !== null} onClick={() => onChange({})}>
              Reset
            </button>
          )}
        </footer>
      </section>
    </div>,
    document.body
  )
}
