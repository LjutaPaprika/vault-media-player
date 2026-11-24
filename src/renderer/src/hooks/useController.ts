import { useCallback, useEffect, useRef } from 'react'
import { absorb, emptyMemory, newPresses, type ControllerButton, type PadMemory } from './padEdges'

export type { ControllerButton } from './padEdges'

interface Options {
  onButton: (btn: ControllerButton) => void
  /** How often to poll in ms (default 100) */
  pollInterval?: number
  /** Set false to pause handling without unmounting */
  enabled?: boolean
  /** Also report X, Y, bumpers, triggers and View. */
  extended?: boolean
}

/**
 * Polls the Gamepad API and fires onButton for each newly pressed input.
 * Uses a stable ref for the callback so the interval never restarts on re-render.
 * Returns a resetState function that clears the previous-position tracking,
 * which callers should invoke whenever focus changes to a new component.
 */
function snapshotGamepad(mem: PadMemory): void {
  absorb(mem, navigator.getGamepads()[0])
}

export function useController({ onButton, pollInterval = 100, enabled = true, extended = false }: Options): { resetState: () => void } {
  const mem = useRef<PadMemory>(emptyMemory())
  const onButtonRef = useRef(onButton)
  // Keep ref current on every render so closures are never stale
  useEffect(() => { onButtonRef.current = onButton })

  // Warm-start on mount: pre-seed held buttons so they don't re-fire immediately
  useEffect(() => { snapshotGamepad(mem.current) }, [])

  const resetState = useCallback(() => {
    snapshotGamepad(mem.current)
  }, [])

  useEffect(() => {
    if (!enabled) return

    // Listening (again): while disabled nothing was recorded, so the memory is
    // whatever the pad looked like when this last listened. Left stale, a button
    // that was up then and is held now (the press that just handed control to
    // this screen) fires here too, and one that was down then and pressed again
    // now is swallowed.
    snapshotGamepad(mem.current)

    // A controller is a shared device, not one this app owns. While the window
    // is unfocused the same pad is usually driving something else — a game under
    // Steam, most often — and acting on it there meant the library was changing
    // volume and jumping between screens behind the game.
    //
    // State is still snapshotted while unfocused rather than skipped outright:
    // buttons held during that time must be recorded as already-down, or the
    // first tick after focus returns sees them as fresh presses and fires a
    // burst of actions the user never aimed at this app.
    const onFocus = (): void => { snapshotGamepad(mem.current) }
    window.addEventListener('focus', onFocus)

    const interval = setInterval(() => {
      const gamepads = navigator.getGamepads()
      const gp = gamepads[0]
      if (!gp) return

      if (!document.hasFocus()) {
        snapshotGamepad(mem.current)
        return
      }

      for (const btn of newPresses(mem.current, gp, extended)) onButtonRef.current(btn)
    }, pollInterval)

    return () => {
      clearInterval(interval)
      window.removeEventListener('focus', onFocus)
    }
  }, [pollInterval, enabled, extended]) // onButton intentionally omitted — handled via ref

  return { resetState }
}
