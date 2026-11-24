import { useCallback, useEffect, useRef, useState } from 'react'
import { useController } from '../hooks/useController'
import PosterModal, {
  Actions, Chip, Chips, CloseIcon, PlayIcon, PrimaryButton, SecondaryButton,
  SectionLabel, Spacer, Tile, Tiles, Title
} from './PosterModal'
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
  status: PadAddonStatus | null
  confirming: boolean
  busy: boolean
  message: string | null
  /** turn off, or (when off) show what would be added */
  toggle: () => void
  confirm: () => void
  cancel: () => void
}

function usePadAddon(exe: string | null | undefined): Addon {
  const [status, setStatus] = useState<PadAddonStatus | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const state = useRef({ status, confirming, busy })
  state.current = { status, confirming, busy }

  useEffect(() => {
    if (!exe) return
    let live = true
    void window.api.padAddon.gameStatus(exe).then((r) => { if (live && r.ok) setStatus(r.status) })
    return () => { live = false }
  }, [exe])

  const set = useCallback(async (on: boolean) => {
    if (!exe) return
    setBusy(true)
    setMessage(null)
    const r = await window.api.padAddon.setGame(exe, on)
    setBusy(false)
    setConfirming(false)
    if (!r.ok) { setMessage(r.error); return }
    setStatus(r.status)
    if (r.kept.length) setMessage(r.kept.map((k) => `${k.file} was kept: ${k.why}.`).join(' '))
    else setMessage(on ? 'On. It takes effect the next time the game starts.' : 'Off. The game folder is back as it was.')
  }, [exe])

  return {
    status, confirming, busy, message,
    toggle: () => {
      const s = state.current
      if (!s.status || s.busy) return
      if (s.status.on) void set(false)
      else if (!s.status.problems.length) { setMessage(null); setConfirming(true) }
    },
    confirm: () => { if (state.current.confirming && !state.current.busy) void set(true) },
    cancel: () => setConfirming(false)
  }
}

/** A folder, shortened to the game's own part of the path. */
const shortDir = (rel: string): string => rel.split('/').slice(0, -1).join('/').replace(/^games\/pc\//i, '')

function AddonSection({ addon }: { addon: Addon }): JSX.Element {
  const s = addon.status
  if (!s) return <p className={styles.detecting}>Checking the controller add-on…</p>
  return (
    <div className={styles.addon}>
      {addon.confirming ? (
        <div className={styles.addonConfirm}>
          <span className={styles.addonTitle}>Add Vault's controller add-on?</span>
          {s.files.map((f) => (
            <span key={f} className={styles.addonSub}>Adds <code>{f.split('/').pop()}</code> to <code>{shortDir(f)}</code></span>
          ))}
          {s.warnings.map((w) => <span key={w} className={styles.addonWarn}>{w}</span>)}
          <span className={styles.addonSub}>Nothing is replaced, and turning it off removes exactly this.</span>
          <div className={styles.addonButtons}>
            <button className={styles.addonBtn} onClick={addon.cancel} disabled={addon.busy}>Cancel <kbd>B</kbd></button>
            <button className={`${styles.addonBtn} ${styles.addonBtnPrimary}`} onClick={addon.confirm} disabled={addon.busy}>Add <kbd>A</kbd></button>
          </div>
        </div>
      ) : (
        <div className={styles.addonRow}>
          <div className={styles.addonText}>
            <span className={styles.addonTitle}>
              Any controller {s.on ? <span className={styles.addonOn}>On</span> : <span className={styles.addonOff}>Off</span>}
            </span>
            <span className={styles.addonSub}>
              {s.on
                ? 'Controllers that aren\'t Xbox controllers work in this game. Turn it off to use only what Windows sees.'
                : s.problems.length
                  ? s.problems.join(' ')
                  : 'Lets controllers that aren\'t Xbox controllers (PlayStation, Switch, Steam Controller...) work in this game.'}
            </span>
          </div>
          <button className={styles.addonBtn} onClick={addon.toggle} disabled={addon.busy || (!s.on && s.problems.length > 0)}>
            {s.on ? 'Turn off' : 'Turn on'} <kbd>X</kbd>
          </button>
        </div>
      )}
      {addon.message && <span className={styles.addonMessage}>{addon.message}</span>}
    </div>
  )
}

/** Launch confirmation for a game: cover, playtime and a system check. */
export default function GameLaunchModal(p: Props): JSX.Element {
  const overall = overallStatus(p.comparison)
  const addon = usePadAddon(p.addonExe)
  const addonRef = useRef(addon)
  addonRef.current = addon

  // A gamepad: A plays, B closes, X turns the controller add-on on or off (then A adds it, B cancels).
  const { resetState } = useController({ extended: true, onButton: (btn) => {
    const a = addonRef.current
    if (p.addonExe && a.confirming) {
      if (btn === 'confirm') a.confirm()
      if (btn === 'back') a.cancel()
      return
    }
    if (btn === 'confirm') p.onLaunch()
    if (btn === 'back') p.onCancel()
    if (btn === 'x' && p.addonExe) a.toggle()
  } })
  // Swallow the press that opened the modal so it doesn't launch the game too.
  useEffect(() => { resetState() }, [])

  return (
    <PosterModal posterPath={p.posterPath} closing={p.closing} onClose={p.onCancel}>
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
      {p.addonExe && (
        <>
          <SectionLabel>Controller add-on</SectionLabel>
          <AddonSection addon={addon} />
        </>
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
