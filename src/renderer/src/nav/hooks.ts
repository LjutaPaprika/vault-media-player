// How screens talk to the pad navigator (padNav.ts).

import { useEffect, useRef } from 'react'
import { addCapture, addInterceptor, type PadInterceptor } from './padNav'

/**
 * Hands the whole pad to this screen while `active` (the book reader, binding a button, a game): the navigator
 * moves nothing and presses nothing. The screen reads the pad itself (useController).
 */
export function usePadCapture(active = true): void {
  useEffect(() => (active ? addCapture() : undefined), [active])
}

/**
 * Lets this screen take presses before the navigator while `active`. The handler returns true for a press it
 * handled. The latest screen to start intercepting is asked first.
 */
export function usePadIntercept(handler: PadInterceptor, active = true): void {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => (active ? addInterceptor(() => ref.current) : undefined), [active])
}

/** B closes this (a menu) while it is open, instead of going back a level behind it. */
export function usePadBack(close: () => void, open: boolean): void {
  usePadIntercept((p) => {
    if (p !== 'back') return false
    close()
    return true
  }, open)
}
