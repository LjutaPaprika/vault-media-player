// The controller's navigator: moves the highlight (real DOM focus) around whatever is on screen and presses
// what it lands on. See README.md in this folder for the design.

import { firstInReadingOrder, nearestTo, pickInDirection, type Dir, type Rect } from './spatial'
import { absorbPad, createPadState, readPad, type PadPress, type PadReading } from './padInput'

export type { PadPress } from './padInput'

/** What the navigator needs from the app. */
export interface PadNavHost {
  /** The open section (sidebar page id): memory is kept per section. */
  page(): string
  /** Tells the app which side has the highlight ('sidebar' or 'content'), for handlers keyed on it. */
  setZone(zone: 'sidebar' | 'content'): void
}

// Not colour or file inputs: they open system dialogs a controller can't work
const REACHABLE = 'button, a[href], input:not([type="hidden"]):not([type="color"]):not([type="file"]), select, textarea, [data-pad], [tabindex]:not([tabindex="-1"])'
/** A screen that just changed waits this long for its starting item before taking the first one it has. */
const SETTLE_MS = 600
/** How far LT/RT move, as a share of the list's visible height. */
const PAGE_SHARE = 0.85

// ── Screens that take buttons first, or the whole pad ────────────────────────────────────────────

/** Return true to say the press was handled (the navigator then does nothing with it). */
export type PadInterceptor = (press: PadPress, focused: Element | null) => boolean

const interceptors: { fn: () => PadInterceptor }[] = []
let captures = 0

/** Registers an interceptor; the latest registered is asked first. Returns the unregister function. */
export function addInterceptor(fn: () => PadInterceptor): () => void {
  const entry = { fn }
  interceptors.push(entry)
  return () => { const i = interceptors.indexOf(entry); if (i >= 0) interceptors.splice(i, 1) }
}

/** Hands the whole pad to a screen until the returned function is called. */
export function addCapture(): () => void {
  captures++
  let done = false
  return () => { if (!done) { done = true; captures-- } }
}

// ── DOM helpers ──────────────────────────────────────────────────────────────────────────────────

function rectOf(el: Element): Rect {
  const r = el.getBoundingClientRect()
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
}

export function isReachable(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement) || !el.isConnected) return false
  if (!el.matches(REACHABLE)) return false
  if ((el as HTMLButtonElement).disabled) return false
  if (el.closest('[data-pad-skip], [inert], [aria-hidden="true"]')) return false
  const r = el.getBoundingClientRect()
  if (r.width < 1 || r.height < 1) return false
  const check = (el as { checkVisibility?: (o: { visibilityProperty: boolean }) => boolean }).checkVisibility
  return check ? check.call(el, { visibilityProperty: true }) : true
}

/** The open layers (modals and menus), bottom first. */
function openScopes(): Element[] {
  return Array.from(document.querySelectorAll('[data-pad-scope]')).filter((s) => {
    const r = s.getBoundingClientRect()
    return r.width > 0 && r.height > 0
  })
}

/** The top layer: the last open modal or menu, or the whole window. */
function topScope(): Element {
  const open = openScopes()
  return open[open.length - 1] ?? document.body
}

function reachableIn(root: Element): HTMLElement[] {
  return Array.from(root.querySelectorAll(REACHABLE)).filter(isReachable)
}

type Region = 'sidebar' | 'content' | 'player'
function regionOf(el: Element): Region {
  const r = el.closest('[data-pad-region]')?.getAttribute('data-pad-region')
  return r === 'sidebar' || r === 'player' ? r : 'content'
}

function contentRoot(): Element | null {
  return document.querySelector('[data-pad-region="content"]')
}

function activeSection(): HTMLElement | null {
  const el = document.querySelector('[data-pad-nav][aria-current="page"]')
  return isReachable(el) ? el : null
}

function scrolls(el: Element): boolean {
  const oy = getComputedStyle(el).overflowY
  return (oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1
}

function scrollParent(el: Element): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) if (scrolls(p)) return p
  return null
}

/** The nearest ancestor that scrolls `el` (a row or list with more than fits), or null. */
function clipParent(el: Element, cache: Map<Element, boolean>): HTMLElement | null {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    let clips = cache.get(p)
    if (clips === undefined) {
      // Layout sizes first (cheap); the style only for what overflows
      clips = (p.scrollWidth > p.clientWidth + 1 || p.scrollHeight > p.clientHeight + 1) &&
        (() => { const st = getComputedStyle(p); return st.overflowX !== 'visible' || st.overflowY !== 'visible' })()
      cache.set(p, clips)
    }
    if (clips) return p
  }
  return null
}

/** Whether `el` is out of view inside whatever clips it (a card scrolled off the end of a row). */
function scrolledAway(el: Element, cache: Map<Element, boolean>): HTMLElement | null {
  const box = clipParent(el, cache)
  if (!box) return null
  const r = el.getBoundingClientRect()
  const v = box.getBoundingClientRect()
  return r.right <= v.left + 1 || r.left >= v.right - 1 || r.bottom <= v.top + 1 || r.top >= v.bottom - 1 ? box : null
}

/** The open section's scrolling area (for pages with nothing to select, such as Stats). */
function contentScroller(): HTMLElement | null {
  const root = contentRoot()
  if (!root) return null
  const queue: Element[] = [root]
  while (queue.length) {
    const el = queue.shift()!
    if (el instanceof HTMLElement && scrolls(el)) return el
    queue.push(...Array.from(el.children))
  }
  return null
}

// ── The navigator ────────────────────────────────────────────────────────────────────────────────

/** Whether the pad was the last thing used: the highlight shows only then. */
let padMode = false
function setPadMode(on: boolean): void {
  if (padMode === on) return
  padMode = on
  document.documentElement.toggleAttribute('data-pad-mode', on)
}
export function isPadMode(): boolean { return padMode }

/** How long the last press took to handle, in ms (read by the QA scripts through window.__padNavMs). */
let lastHandleMs = 0
Object.defineProperty(window, '__padNavMs', { get: () => lastHandleMs, configurable: true })

/** Escape events the navigator sends for B carry this, so App can tell them from the keyboard's. */
const PAD_ESCAPE = Symbol('vault-pad-escape')
export function isPadEscape(e: Event): boolean { return (e as unknown as Record<symbol, boolean>)[PAD_ESCAPE] === true }

interface Memory { el: WeakRef<HTMLElement> | null; ids: string[] }

let host: PadNavHost | null = null
const state = createPadState()
const memory = new Map<string, Memory>()
/** Layers the highlight went into, each with what had it before (to go back to when the layer closes). */
const layers: { scope: Element; before: HTMLElement | null }[] = []
let lastRegion: Region = 'sidebar'
/** Since when the highlight has been lost (its item left the page), waiting for the new screen. */
let lostSince: number | null = null
/** After opening a section: step into it once it has drawn. */
let enterSince: number | null = null

function remember(el: HTMLElement): void {
  if (!host) return
  const region = regionOf(el)
  lastRegion = region
  host.setZone(region === 'sidebar' ? 'sidebar' : 'content')
  if (region !== 'content') return
  const key = host.page()
  const m = memory.get(key) ?? { el: null, ids: [] }
  m.el = new WeakRef(el)
  const id = el.getAttribute('data-pad-id')
  if (id) m.ids = [id, ...m.ids.filter((x) => x !== id)].slice(0, 8)
  memory.set(key, m)
}

function focusEl(el: HTMLElement): void {
  el.focus({ preventScroll: true })
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  remember(el)
}

/** The section's remembered item, if it is still on screen. */
function remembered(root: Element): HTMLElement | null {
  const m = host ? memory.get(host.page()) : undefined
  if (!m) return null
  const el = m.el?.deref() ?? null
  if (el && root.contains(el) && isReachable(el)) return el
  for (const id of m.ids) {
    const hit = root.querySelector(`[data-pad-id="${CSS.escape(id)}"]`)
    if (isReachable(hit)) return hit
  }
  return null
}

/** Where to start in `root`: what it marks as its start, the remembered item, or (once settled) the first item. */
function startIn(root: Element, settled: boolean, useMemory: boolean): HTMLElement | null {
  const mem = useMemory ? remembered(root) : null
  if (mem) return mem
  const marked = Array.from(root.querySelectorAll('[data-pad-default]')).find(isReachable)
  if (marked) return marked
  if (!settled) return null
  // Not a text field, where it can be helped: a controller can't type (YouTube's search box came first)
  const all = reachableIn(root)
  const typing = (el: HTMLElement): boolean =>
    el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'button', 'submit'].includes(el.type))
  const pool = all.some((el) => !typing(el)) ? all.filter((el) => !typing(el)) : all
  const i = firstInReadingOrder(pool.map(rectOf))
  return i >= 0 ? pool[i] : null
}

function current(scope: Element): HTMLElement | null {
  const a = document.activeElement
  return isReachable(a) && scope.contains(a) ? a : null
}

/** Follows layers opening and closing: into a new one, and back to where you were when it closes. */
function syncLayers(now: number): void {
  const open = openScopes()
  let restore: HTMLElement | null | undefined
  while (layers.length && !open.includes(layers[layers.length - 1].scope)) restore = layers.pop()!.before
  const top = open[open.length - 1]
  if (top && layers[layers.length - 1]?.scope !== top) {
    const a = document.activeElement
    layers.push({ scope: top, before: isReachable(a) && !top.contains(a) ? a : null })
    if (!top.contains(a)) lostSince = now
    return
  }
  if (restore !== undefined) {
    if (restore && isReachable(restore)) { focusEl(restore); lostSince = null }
    else lostSince = now
  }
}

/** Keeps the highlight on something while the pad is in use: new layers, swapped screens, a section opened. */
function maintain(now: number): void {
  syncLayers(now)
  const scope = topScope()

  if (enterSince !== null && scope === document.body) {
    const root = contentRoot()
    const target = root ? startIn(root, now - enterSince > SETTLE_MS, true) : null
    if (target) { focusEl(target); enterSince = null; lostSince = null; return }
    if (now - enterSince > SETTLE_MS) enterSince = null
    return
  }

  if (current(scope)) { lostSince = null; return }
  if (lostSince === null) { lostSince = now; return }
  const settled = now - lostSince > SETTLE_MS
  let target: HTMLElement | null
  if (scope !== document.body) target = startIn(scope, true, false)
  else if (lastRegion === 'sidebar') target = activeSection() ?? startIn(document.body, settled, false)
  else {
    const root = contentRoot()
    target = (root && startIn(root, settled, true)) ?? (settled ? activeSection() : null)
  }
  if (target) { focusEl(target); lostSince = null }
}

/** Puts the highlight somewhere right away (no waiting for a screen to settle). */
function placeNow(): void {
  const now = performance.now()
  lostSince = now - SETTLE_MS - 1
  maintain(now)
}

function stepInto(): void {
  enterSince = performance.now()
}

function move(dir: Dir): void {
  const scope = topScope()
  const cur = current(scope)
  if (!cur) { placeNow(); return }

  // Sliders and dropdowns take left/right as their own
  if ((dir === 'left' || dir === 'right') && cur instanceof HTMLInputElement && cur.type === 'range') {
    stepRange(cur, dir === 'right' ? 1 : -1); return
  }
  if ((dir === 'left' || dir === 'right') && cur instanceof HTMLSelectElement) {
    stepSelect(cur, dir === 'right' ? 1 : -1); return
  }

  const from = regionOf(cur)
  // Right on a section in the sidebar opens it (if it isn't open) and steps into it
  if (dir === 'right' && scope === document.body && from === 'sidebar' && cur.hasAttribute('data-pad-nav')) {
    if (cur.getAttribute('aria-current') !== 'page') { cur.click(); stepInto(); return }
    const root = contentRoot()
    const target = root ? startIn(root, true, true) : null
    if (target) focusEl(target)
    return
  }

  // Within the area you're in first (content, sidebar, player bar); only from its edge into the next. Without
  // this, Left from an episode jumped to the sidebar item level with it, over the show's own left column.
  // Something scrolled out of view in its row or list is reachable only from inside that row or list (by
  // stepping along it): from Home's Scan button, Right found a card scrolled off the end of a row.
  const vertical = dir === 'up' || dir === 'down'
  const clipCache = new Map<Element, boolean>()
  const all = reachableIn(scope).filter((el) => {
    // never onto what holds the current item (a panel resting with focus on itself)
    if (el === cur || el.contains(cur)) return false
    const away = scrolledAway(el, clipCache)
    return !away || away.contains(cur)
  })
  const here = all.filter((el) => regionOf(el) === from)
  let i = pickInDirection(rectOf(cur), here.map(rectOf), dir)
  let pool = here
  // From the edge of an area into the next: the sidebar only sideways (Up from its top item went into the page)
  const next = all.filter((el) => !(vertical && (from === 'sidebar' || regionOf(el) === 'sidebar')))
  if (i < 0) { pool = next; i = pickInDirection(rectOf(cur), next.map(rectOf), dir) }
  if (i < 0) {
    // Nothing more that way: show the rest of the page (text below the last item, say)
    if ((dir === 'up' || dir === 'down') && from === 'content') {
      // only what scrolls inside the open layer: a window over a page never scrolls the page behind it
      const box = scrollParent(cur)
      if (box && (scope === document.body || scope.contains(box))) box.scrollBy({ top: (dir === 'down' ? 1 : -1) * box.clientHeight * 0.3 })
    }
    return
  }
  let target = pool[i]
  if (scope === document.body) {
    const to = regionOf(target)
    if (to === 'sidebar' && from !== 'sidebar') target = activeSection() ?? target
    else if (to === 'content' && from === 'sidebar') {
      const root = contentRoot()
      target = (root && startIn(root, true, true)) ?? target
    }
  }
  focusEl(target)
}

function setInputValue(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  // React tracks the value it set; going through the prototype's setter makes it see the change as the user's
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function stepRange(el: HTMLInputElement, sign: 1 | -1): void {
  const min = Number(el.min || 0)
  const max = Number(el.max || 100)
  const step = el.step && el.step !== 'any' ? Number(el.step) : (max - min) / 100
  // Long ranges (a track's seek bar in seconds) move 2% a press; short ones a step
  const by = Math.max(step, (max - min) / 50)
  setInputValue(el, String(Math.min(max, Math.max(min, Number(el.value) + sign * by))))
}

function stepSelect(el: HTMLSelectElement, sign: 1 | -1): void {
  const opts = Array.from(el.options).filter((o) => !o.disabled)
  const at = opts.findIndex((o) => o.value === el.value)
  const next = opts[Math.min(opts.length - 1, Math.max(0, at + sign))]
  if (next && next.value !== el.value) setInputValue(el, next.value)
}

function confirm(): void {
  const scope = topScope()
  const cur = current(scope)
  if (!cur) { placeNow(); return }
  if (cur instanceof HTMLSelectElement) { stepSelect(cur, 1); return }
  // A on a section opens it and stays in the sidebar; Right (moving into the page) steps in
  cur.click()
}

function back(): void {
  // Through the keyboard's back chain: modals and detail pages already answer Escape. If nothing does, App
  // sees it marked as ours and goes to the sidebar.
  const target = document.activeElement instanceof HTMLElement ? document.activeElement : document.body
  const e = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
  Object.defineProperty(e, PAD_ESCAPE, { value: true })
  target.dispatchEvent(e)
}

/** Moves the highlight to the open section in the sidebar. */
export function focusSidebar(): void {
  if (!padMode || topScope() !== document.body) return
  const el = activeSection()
  if (el) focusEl(el)
}

function contextMenu(): void {
  const cur = current(topScope())
  if (!cur) return
  const r = cur.getBoundingClientRect()
  cur.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, button: 2, clientX: r.left + r.width / 2, clientY: r.top + Math.min(r.height / 2, 40)
  }))
}

function section(delta: 1 | -1): void {
  if (topScope() !== document.body) return
  const navs = Array.from(document.querySelectorAll('[data-pad-nav]')).filter(isReachable)
  const at = navs.findIndex((n) => n.getAttribute('aria-current') === 'page')
  const next = navs[at + delta]
  if (!next) return
  // From the sidebar the highlight stays there, on the new section; from the page it goes into the new one
  const fromSidebar = regionOf(document.activeElement ?? document.body) === 'sidebar'
  next.click()
  focusEl(next)
  if (!fromSidebar) stepInto()
}

function page(delta: 1 | -1): void {
  const scope = topScope()
  const cur = current(scope)
  // In the sidebar, or on a page with nothing to select (Stats): LT/RT scroll the page itself
  const box = (cur && regionOf(cur) === 'content' && scrollParent(cur)) || (scope === document.body ? contentScroller() : null)
  // never the page behind an open window
  if (!box || (scope !== document.body && !scope.contains(box))) return
  if (!cur || !box.contains(cur)) { box.scrollBy({ top: delta * box.clientHeight * PAGE_SHARE }); return }
  const before = rectOf(cur)
  const top = box.scrollTop
  box.scrollTop = top + delta * box.clientHeight * PAGE_SHARE
  const moved = box.scrollTop !== top
  const view = box.getBoundingClientRect()
  const inBox = reachableIn(box).filter((el) => {
    if (!scope.contains(el)) return false
    const r = el.getBoundingClientRect()
    return r.bottom > view.top && r.top < view.bottom
  })
  if (!inBox.length) return
  let target: HTMLElement
  if (moved) {
    // The item now at the same spot on screen: a page further on
    const i = nearestTo((before.left + before.right) / 2, (before.top + before.bottom) / 2, inBox.map(rectOf))
    target = inBox[i]
  } else {
    // Already at the end: the last (or first) item
    const rects = inBox.map(rectOf)
    let i = 0
    rects.forEach((r, j) => { if (delta > 0 ? r.bottom >= rects[i].bottom : r.top <= rects[i].top) i = j })
    target = inBox[i]
  }
  if (target !== cur) focusEl(target)
}

function handle(p: PadPress): void {
  const focused = document.activeElement
  for (let i = interceptors.length - 1; i >= 0; i--) {
    if (interceptors[i].fn()(p, focused)) return
  }
  switch (p) {
    case 'up': case 'down': case 'left': case 'right': move(p); break
    case 'confirm': confirm(); break
    case 'back': back(); break
    case 'x': contextMenu(); break
    case 'lb': section(-1); break
    case 'rb': section(1); break
    case 'lt': page(-1); break
    case 'rt': page(1); break
  }
}

function firstPad(): PadReading | null {
  const pads = navigator.getGamepads?.() ?? []
  for (const p of pads) if (p) return p
  return null
}

/** Starts the navigator; returns the function that stops it. */
export function startPadNav(h: PadNavHost): () => void {
  host = h
  let raf = 0
  let stopped = false
  const tick = (): void => {
    if (stopped) return
    raf = requestAnimationFrame(tick)
    const now = performance.now()
    const gp = firstPad()
    if (!gp || captures > 0 || !document.hasFocus()) { absorbPad(state, gp, now); return }
    const presses = readPad(state, gp, now)
    if (presses.length) {
      const wasOff = !padMode
      setPadMode(true)
      // Coming from the mouse, the first press shows where you are before it moves you
      if (wasOff && !current(topScope())) { placeNow(); return }
    }
    if (padMode) maintain(now)
    for (const p of presses) {
      const t0 = performance.now()
      try { handle(p) } catch (e) { console.error('[pad-nav]', e) }
      lastHandleMs = performance.now() - t0
    }
  }
  raf = requestAnimationFrame(tick)

  // The mouse (or a real key) takes over: hide the highlight
  const off = (e: Event): void => {
    if (!e.isTrusted) return
    if (e instanceof MouseEvent && e.type === 'mousemove' && Math.abs(e.movementX) + Math.abs(e.movementY) < 3) return
    setPadMode(false)
  }
  window.addEventListener('mousemove', off, true)
  window.addEventListener('mousedown', off, true)
  window.addEventListener('keydown', off, true)
  return () => {
    stopped = true
    cancelAnimationFrame(raf)
    window.removeEventListener('mousemove', off, true)
    window.removeEventListener('mousedown', off, true)
    window.removeEventListener('keydown', off, true)
    setPadMode(false)
    host = null
  }
}
