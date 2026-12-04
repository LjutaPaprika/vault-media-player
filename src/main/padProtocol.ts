// Reading Vault Pad's output (native/vault-pad/vault-pad.c documents the lines) and keeping the picture of the
// connected controllers it describes. Pure, so it is tested without the helper.

export interface PadInfo {
  id: number
  name: string
  /** SDL_GamepadType */
  type: number
  vendor: number
  product: number
  /** SDL_GamepadButtonLabel of the south, east, west and north face buttons */
  labels: [number, number, number, number]
}

export interface PadState {
  id: number
  /** bit n: SDL_GamepadButton n is down */
  buttons: number
  /** left x, left y, right x, right y: -32768..32767, y down positive */
  sticks: [number, number, number, number]
  /** left, right: 0..32767 */
  triggers: [number, number]
}

export type PadEvent =
  | { e: 'hello'; protocol: number; sdl: string }
  | { e: 'add'; pad: PadInfo }
  | { e: 'del'; id: number }
  | { e: 's'; state: PadState }

const int = (s: string | undefined): number | null => {
  if (s === undefined || !/^-?\d+$/.test(s)) return null
  return Number(s)
}

/** One line of output, or null for anything that isn't a well-formed line. */
export function parsePadLine(line: string): PadEvent | null {
  const t = line.replace(/\r?\n$/, '')
  const f = t.split(' ')
  switch (f[0]) {
    case 'hello': {
      const protocol = int(f[1])
      return protocol === null || !f[2] ? null : { e: 'hello', protocol, sdl: f[2] }
    }
    case 'add': {
      const id = int(f[1]), type = int(f[2])
      const vendor = /^[0-9a-f]{1,4}$/i.test(f[3] ?? '') ? parseInt(f[3], 16) : null
      const product = /^[0-9a-f]{1,4}$/i.test(f[4] ?? '') ? parseInt(f[4], 16) : null
      if (id === null || type === null || vendor === null || product === null || !/^\d{4}$/.test(f[5] ?? '')) return null
      const labels = f[5].split('').map(Number) as PadInfo['labels']
      const name = f.slice(6).join(' ').trim() || 'Controller'
      return { e: 'add', pad: { id, name, type, vendor, product, labels } }
    }
    case 'del': {
      const id = int(f[1])
      return id === null ? null : { e: 'del', id }
    }
    case 's': {
      if (f.length !== 9 || !/^[0-9a-f]{1,8}$/i.test(f[2])) return null
      const n = f.slice(3).map(int)
      if (n.some((v) => v === null)) return null
      const id = int(f[1])
      if (id === null) return null
      const v = n as number[]
      return { e: 's', state: { id, buttons: parseInt(f[2], 16) >>> 0, sticks: [v[0], v[1], v[2], v[3]], triggers: [v[4], v[5]] } }
    }
    default:
      return null
  }
}

/** The connected controllers, in the order they were connected, each with its latest state. */
export interface PadSnapshot {
  running: boolean
  sdl: string | null
  pads: { info: PadInfo; state: PadState }[]
}

export function emptySnapshot(): PadSnapshot {
  return { running: false, sdl: null, pads: [] }
}

const restState = (id: number): PadState => ({ id, buttons: 0, sticks: [0, 0, 0, 0], triggers: [0, 0] })

/** Applies one event to the snapshot (in place) and returns it. */
export function applyPadEvent(snap: PadSnapshot, ev: PadEvent): PadSnapshot {
  if (ev.e === 'hello') { snap.running = true; snap.sdl = ev.sdl; snap.pads = [] }
  else if (ev.e === 'add') {
    const at = snap.pads.findIndex((p) => p.info.id === ev.pad.id)
    if (at >= 0) snap.pads[at].info = ev.pad
    else snap.pads.push({ info: ev.pad, state: restState(ev.pad.id) })
  } else if (ev.e === 'del') snap.pads = snap.pads.filter((p) => p.info.id !== ev.id)
  else {
    const p = snap.pads.find((x) => x.info.id === ev.state.id)
    if (p) p.state = ev.state
  }
  return snap
}

// ---- trackpad settings (sent to the helper as a "cfg" line) ----------------------------------------------------

/** The trackpad mouse's settings: haptics 0 off, 1 low, 2 medium, 3 high; cursor speed in percent. */
export interface TrackpadSettings {
  mouse: boolean
  haptics: 0 | 1 | 2 | 3
  speed: number
}

export const TRACKPAD_DEFAULTS: TrackpadSettings = { mouse: true, haptics: 2, speed: 100 }
/** the cursor speeds offered in Settings */
export const TRACKPAD_SPEEDS = [70, 100, 140] as const

/** Settings as stored (JSON), with anything missing or out of range back at its default. */
export function readTrackpadSettings(raw: string | null | undefined): TrackpadSettings {
  let v: Partial<Record<keyof TrackpadSettings, unknown>> = {}
  try { const p = raw ? JSON.parse(raw) : null; if (p && typeof p === 'object') v = p } catch { /* default */ }
  const haptics = typeof v.haptics === 'number' && [0, 1, 2, 3].includes(v.haptics) ? v.haptics as TrackpadSettings['haptics'] : TRACKPAD_DEFAULTS.haptics
  const speed = typeof v.speed === 'number' && Number.isFinite(v.speed) ? Math.round(Math.min(400, Math.max(25, v.speed))) : TRACKPAD_DEFAULTS.speed
  const mouse = typeof v.mouse === 'boolean' ? v.mouse : TRACKPAD_DEFAULTS.mouse
  return { mouse, haptics, speed }
}

/** The line the helper reads (native/vault-pad/vault-pad.c): cfg <haptics> <speed %> <mouse 0/1>. */
export function trackpadConfigLine(s: TrackpadSettings): string {
  return `cfg ${s.haptics} ${Math.round(s.speed)} ${s.mouse ? 1 : 0}\n`
}
