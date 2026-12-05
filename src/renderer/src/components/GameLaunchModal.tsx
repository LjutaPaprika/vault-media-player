import { useCallback, useEffect, useRef, useState } from 'react'
import { usePadIntercept } from '../nav/hooks'
import PosterModal, {
  Actions, Chip, Chips, CloseIcon, PlayIcon, PrimaryButton, SecondaryButton,
  SectionLabel, Spacer, Tile, Tiles, Title
} from './PosterModal'
import type { GameControls } from '../../../main/gameControls'
import ControlsPanel from './ControlsPanel'
import { MAP_INPUTS, type ControllerMap } from '../../../main/controllerMap'
import styles from './GameLaunchModal.module.css'

export type Status = 'ok' | 'warn' | 'fail' | 'info'

export interface CompareRow {
  label: string
  required: string
  actual: string
  status: Status
}

interface Props {
  title: string
  platform: string
  emulator: string | null
  playtime: string | null
  posterPath: string | null
  comparison: CompareRow[] | null
  warning: string | null
  launchError: string | null
  hasFail: boolean
  closing: boolean
  /** A PC game on Windows: its program, for the controller add-on section (null hides it). */
  addonExe?: string | null
  /** The launched file (program or ROM) and its platform, for the game's controls (null hides them). */
  controlsFile?: string | null
  controlsPlatform?: string
  onCancel: () => void
  onLaunch: () => void
}

function StatusIcon({ status }: { status: Status }): JSX.Element {
  return (
    <span className={`${styles.statusIcon} ${styles[`s_${status}`]}`} aria-hidden>
      <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        {status === 'ok'   && <path d="M3.5 8.5l3 3 6-7" />}
        {status === 'warn' && <><path d="M8 4v5" /><path d="M8 12h.01" /></>}
        {status === 'fail' && <><path d="M4.5 4.5l7 7" /><path d="M11.5 4.5l-7 7" /></>}
        {status === 'info' && <path d="M8 8h.01" strokeWidth="4" />}
      </svg>
    </span>
  )
}

/** Each spec as one line: what you have, with what's required underneath. */
function SpecList({ rows }: { rows: CompareRow[] | null }): JSX.Element {
  if (!rows) return <p className={styles.detecting}>Detecting system specs…</p>
  return (
    <ul className={styles.specList}>
      {rows.map((r) => (
        <li key={r.label} className={styles.spec}>
          <StatusIcon status={r.status} />
          <span className={styles.specLabel}>{r.label}</span>
          <span className={styles.specBody}>
            <span className={styles.specActual}>{r.actual}</span>
            <span className={styles.specReq}>Required: {r.required}</span>
          </span>
        </li>
      ))}
    </ul>
  )
}

function overallStatus(rows: CompareRow[] | null): { status: Status; text: string } {
  if (!rows) return { status: 'info', text: 'Checking your system…' }
  if (rows.some((r) => r.status === 'fail')) return { status: 'fail', text: 'This PC may not run it' }
  if (rows.some((r) => r.status === 'warn')) return { status: 'warn', text: 'Some specs are below recommended' }
  return { status: 'ok', text: 'Ready to play on this PC' }
}

// ── The controller add-on (main/padAddon.ts): Vault's XInput library beside the game's program ──

interface Addon {
  /** null while it is being checked */
  status: PadAddonStatus | null
  busy: boolean
  error: string | null
  toggle: () => void
}

function usePadAddon(exe: string | null | undefined): Addon {
  const [status, setStatus] = useState<PadAddonStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const state = useRef({ status, busy })
  state.current = { status, busy }

  useEffect(() => {
    if (!exe) return
    let live = true
    void window.api.padAddon.gameStatus(exe).then((r) => { if (live && r.ok) setStatus(r.status) })
    return () => { live = false }
  }, [exe])

  const toggle = useCallback(async () => {
    const s = state.current
    if (!exe || !s.status || s.busy || (!s.status.on && s.status.problems.length)) return
    setBusy(true)
    setError(null)
    const r = await window.api.padAddon.setGame(exe, !s.status.on)
    setBusy(false)
    if (!r.ok) { setError(r.error); return }
    setStatus(r.status)
    if (r.kept.length) setError(r.kept.some((k) => k.why.includes('in use')) ? 'Close the game first' : 'A file was left in place')
  }, [exe])

  return { status, busy, error, toggle: () => { void toggle() } }
}

/** One line: "Any controller", a hint that X toggles it, and an on/off switch. Always the same height. */
function AddonRow({ addon }: { addon: Addon }): JSX.Element {
  const s = addon.status
  const on = !!s?.on
  const blocked = !!s && !s.on && s.problems.length > 0
  const why = blocked ? s!.problems.join(' ') : undefined
  return (
    <div className={styles.addonRow}>
      <span className={styles.addonLabel}>
        Any controller
        {s?.warnings.length ? <span className={styles.addonWarn} title={s.warnings.join(' ')}>!</span> : null}
        <span className={styles.addonHint}>X to toggle</span>
      </span>
      {addon.error && <span className={styles.addonError} title={addon.error}>{addon.error}</span>}
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label="Any controller"
        title={why}
        className={`${styles.switch} ${on ? styles.switchOn : ''}`}
        disabled={!s || addon.busy || blocked}
        onClick={addon.toggle}
      >
        <span className={styles.knob} />
      </button>
    </div>
  )
}

// ── The game's controls (main/controllerMap.ts), offered while the add-on is on for the game or its emulator ──

interface Controls {
  /** the map can change (the add-on is on) */
  available: boolean
  map: ControllerMap
  /** what the buttons do in the game, page by page, if its game.json says */
  actions: GameControls | null
  save: (map: ControllerMap) => void
}

function useControls(file: string | null | undefined, platform: string | undefined, addonOn: boolean | undefined): Controls {
  const [available, setAvailable] = useState(false)
  const [map, setMap] = useState<ControllerMap>({})
  const [actions, setActions] = useState<GameControls | null>(null)
  useEffect(() => {
    if (!file || !platform) return
    let live = true
    void window.api.controls.get(file, platform).then((r) => {
      if (!live || !r.ok) return
      setAvailable(r.available)
      setMap(r.map as ControllerMap)
      setActions(r.actions)
    })
    return () => { live = false }
  }, [file, platform, addonOn])
  const save = useCallback((next: ControllerMap) => {
    if (!file) return
    setMap(next)
    void window.api.controls.set(file, next as Record<string, string>).then((r) => { if (r.ok) setMap(r.map as ControllerMap) })
  }, [file])
  return { available, map, actions, save }
}

/** One line: "Controls", a hint that Y opens them, and how many inputs this game changes. */
function ControlsRow({ map, editable, onOpen }: { map: ControllerMap; editable: boolean; onOpen: () => void }): JSX.Element {
  const changed = MAP_INPUTS.filter((i) => map[i] !== undefined).length
  return (
    <div className={styles.addonRow}>
      <span className={styles.addonLabel}>
        Controls
        <span className={styles.addonHint}>{editable ? 'Y to edit' : 'Y to view'}</span>
      </span>
      <button type="button" className={styles.controlsBtn} onClick={onOpen}>
        {changed && editable ? `${changed} changed` : editable ? 'Default' : 'View'}
      </button>
    </div>
  )
}

/** Launch confirmation for a game: cover, playtime and a system check. */
export default function GameLaunchModal(p: Props): JSX.Element {
  const overall = overallStatus(p.comparison)
  const addon = usePadAddon(p.addonExe)
  const addonRef = useRef(addon)
  addonRef.current = addon
  const controls = useControls(p.controlsFile, p.controlsPlatform, addon.status?.on)
  const [panel, setPanel] = useState(false)
  const showControls = !!p.controlsFile && (controls.available || !!controls.actions)

  // A gamepad, through the app's pad navigator (src/renderer/src/nav): it starts on Play (autoFocus), A presses
  // what is highlighted, B closes (PosterModal's Escape), and X switches the controller add-on.
  // Y opens the game's controls.
  usePadIntercept((btn) => {
    if (btn === 'y' && showControls) { setPanel(true); return true }
    if (btn !== 'x' || !p.addonExe) return false
    addonRef.current.toggle()
    return true
  }, !panel)

  return (
    <PosterModal posterPath={p.posterPath} closing={p.closing} onClose={p.onCancel} escape={!panel}>
      <Title>{p.title}</Title>
      <Chips>
        <Chip accent>{p.platform}</Chip>
        {p.emulator && <Chip>{p.emulator}</Chip>}
      </Chips>
      <Tiles>
        <Tile value={p.playtime ?? '—'} label={p.playtime ? 'Played' : 'Not played yet'} />
        <Tile value={<StatusIcon status={overall.status} />} label={overall.text} />
      </Tiles>
      <SectionLabel>System check</SectionLabel>
      <SpecList rows={p.comparison} />
      {p.warning && <div className={styles.notice}>{p.warning}</div>}
      {p.launchError && <div className={`${styles.notice} ${styles.noticeError}`}>{p.launchError}</div>}
      {p.addonExe && <AddonRow addon={addon} />}
      {showControls && <ControlsRow map={controls.map} editable={controls.available} onOpen={() => setPanel(true)} />}
      {panel && (
        <ControlsPanel title={p.title} map={controls.available ? controls.map : {}} controls={controls.actions}
          editable={controls.available} onChange={controls.save} onClose={() => setPanel(false)} />
      )}
      <Spacer />
      <Actions>
        <SecondaryButton onClick={p.onCancel}><CloseIcon />Cancel</SecondaryButton>
        <PrimaryButton onClick={p.onLaunch} warn={p.hasFail} autoFocus>
          <PlayIcon />
          {p.hasFail ? 'Launch anyway' : 'Play'}
        </PrimaryButton>
      </Actions>
    </PosterModal>
  )
}
