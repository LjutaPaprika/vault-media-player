// What each button does in a PC game, kept in its own game.json on the drive under "controls", beside the
// "requirements". Filled in from the game's own files where it has them (its controller bindings and the names
// its menus use), otherwise from published control lists; "source" says which. Read when the launch window opens,
// so an edit shows without a rescan. The controls panel draws each context as a page: a controller with each
// button's uses beside it.
//
//   "controls": {
//     "source": "game files: Config/Gamepads/Xbox360.ini",
//     "checked": "2026-12-04",
//     "contexts": [
//       { "name": "Playing", "lstick": "Move", "a": ["Jump", "Midair: double jump"], "rt": "Crouch" },
//       { "name": "Menus", "a": "Confirm", "b": "Back" }
//     ]
//   }
//
// Keys are the Xbox controller's inputs (a b x y lb rb lt rt ls rs view menu up down left right) and its two
// sticks. A value is one use, or a list of them (the first is the main one, the rest say when: "Midair: …").
// A button a context doesn't use is left out. Pure, so the renderer shares the types and it is tested headless.

export const CONTROL_KEYS = [
  'lstick', 'rstick', 'a', 'b', 'x', 'y', 'lb', 'rb', 'lt', 'rt', 'ls', 'rs', 'view', 'menu', 'up', 'down', 'left', 'right'
] as const
export type ControlKey = (typeof CONTROL_KEYS)[number]

export interface ControlContext {
  name: string
  /** each input's uses in this context, main one first */
  actions: Partial<Record<ControlKey, string[]>>
}
export interface GameControls { contexts: ControlContext[] }

const MAX_CONTEXTS = 8
const MAX_USES = 3
const MAX_TEXT = 48

const text = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null

function parseContext(raw: unknown, fallbackName: string): ControlContext | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const actions: ControlContext['actions'] = {}
  for (const k of CONTROL_KEYS) {
    const uses = (Array.isArray(r[k]) ? (r[k] as unknown[]) : [r[k]])
      .map((u) => text(u, MAX_TEXT)).filter((u): u is string => !!u).slice(0, MAX_USES)
    if (uses.length) actions[k] = uses
  }
  if (!Object.keys(actions).length) return null
  return { name: text(r.name, 24) ?? fallbackName, actions }
}

/** The controls block from a parsed game.json: its contexts (a block without "contexts" is one context). */
export function parseGameControls(meta: unknown): GameControls | null {
  if (!meta || typeof meta !== 'object') return null
  const c = (meta as Record<string, unknown>).controls
  if (!c || typeof c !== 'object') return null
  const list = Array.isArray((c as Record<string, unknown>).contexts) ? ((c as Record<string, unknown>).contexts as unknown[]) : [c]
  const contexts = list.slice(0, MAX_CONTEXTS)
    .map((x, i) => parseContext(x, list.length > 1 ? `Page ${i + 1}` : 'Controls'))
    .filter((x): x is ControlContext => !!x)
  return contexts.length ? { contexts } : null
}
