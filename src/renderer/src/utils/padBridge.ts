// Makes navigator.getGamepads() return the controllers Vault Pad reads (main/vaultPad.ts), in the browser's
// standard layout, so every bit of controller code in the app (menus, readers, the arcade) works with any
// controller SDL knows, the Steam Controller included, without changing. While the helper isn't running
// (no build for this platform, or it gave up after crashing) Chromium's own list is used, as before.
//
// Only one source at a time: the helper sees Xbox and PlayStation pads too, so mixing in Chromium's list
// would show those twice.

import { applyPadEvent, emptySnapshot, type PadEvent, type PadSnapshot } from '../../../main/padProtocol'
import { toStandard } from './padMapping'

type PadApi = { snapshot: () => Promise<VaultPadSnapshot>; onEvent: (cb: (ev: VaultPadEvent) => void) => () => void }

/** A Gamepad-shaped object for one controller (what the app's code reads of a Gamepad). */
export function toGamepad(p: VaultPadSnapshot['pads'][number], index: number, timestamp: number): Gamepad {
  const std = toStandard(p.info, p.state)
  const hex = (n: number): string => n.toString(16).padStart(4, '0')
  return {
    id: `${p.info.name} (Vault Pad ${hex(p.info.vendor)}:${hex(p.info.product)})`,
    index,
    connected: true,
    mapping: 'standard',
    timestamp,
    buttons: std.buttons,
    axes: std.axes,
    hapticActuators: [],
    vibrationActuator: null
  } as unknown as Gamepad
}

export function installPadBridge(api: PadApi | undefined, nav: Navigator = navigator): void {
  if (!api || typeof nav.getGamepads !== 'function') return
  const native = nav.getGamepads.bind(nav)
  let snap: PadSnapshot = emptySnapshot()
  let built: (Gamepad | null)[] | null = null
  const stamps = new Map<number, number>()

  const onEvent = (ev: VaultPadEvent): void => {
    if (ev.e === 'stopped') snap = emptySnapshot()
    else {
      applyPadEvent(snap, ev as PadEvent)
      if (ev.e === 's') stamps.set(ev.state.id, performance.now())
    }
    built = null
  }
  api.onEvent(onEvent)
  // whatever the helper reported before this page loaded (events sent meanwhile arrive in order around it)
  void api.snapshot().then((s) => { snap = s as PadSnapshot; built = null }).catch(() => { /* keep the native list */ })

  nav.getGamepads = (): (Gamepad | null)[] => {
    if (!snap.running) return native()
    if (!built) {
      const list: (Gamepad | null)[] = snap.pads.map((p, i) => toGamepad(p, i, stamps.get(p.info.id) ?? 0))
      while (list.length < 4) list.push(null)
      built = list
    }
    return built
  }
}
