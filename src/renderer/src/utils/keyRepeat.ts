// A held Enter or Escape acts once.
//
// Windows repeats a held key many times a second after about half a second.
// Enter and Escape are the app's "open" and "back" keys, so each repeat opened,
// played or launched again, or went back another screen. That also hits
// controllers: Steam's desktop layout turns a held A into a held Enter and B into
// Escape. Arrow keys are left alone so holding one still scrolls through a list.

/** The parts of a KeyboardEvent this needs. */
export interface KeyLike {
  key: string
  repeat: boolean
  target: EventTarget | null
}

/** Where a held Enter should still repeat: typing several lines. */
function isMultilineText(target: EventTarget | null): boolean {
  const el = target as { tagName?: string; isContentEditable?: boolean } | null
  return !!el && (el.tagName === 'TEXTAREA' || el.isContentEditable === true)
}

export function isSwallowedRepeat(e: KeyLike): boolean {
  if (!e.repeat) return false
  if (e.key === 'Escape') return true
  if (e.key === 'Enter') return !isMultilineText(e.target)
  return false
}

/**
 * Drops repeated Enter / Escape key-downs before anything sees them: the app's
 * listeners, and the browser's own activation of a focused button (Enter clicks
 * one on every key-down). Install before the app renders, so this capture
 * listener is the first one on the window.
 */
export function installKeyRepeatGuard(win: Pick<Window, 'addEventListener'>): void {
  win.addEventListener('keydown', (e: KeyboardEvent) => {
    if (!isSwallowedRepeat(e)) return
    e.preventDefault()
    e.stopImmediatePropagation()
  }, { capture: true })
}
