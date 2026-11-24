import { useState, useEffect } from 'react'
import AutoplayToggle from '../components/AutoplayToggle'
import { useAppStore } from '../store/appStore'
import PageShell from '../components/PageShell'
import styles from './SettingsPage.module.css'
import {
  applyAccentColor, applyColor, ACCENT_PRESETS,
  DEFAULT_ACCENT, DEFAULT_PILL_LAST_WATCHED, DEFAULT_PILL_EXTRA,
  DEFAULT_SIDEBAR_ACTIVE, DEFAULT_EPISODE_BADGE, DEFAULT_MUSIC_PROGRESS,
  DEFAULT_GENRE_PILL
} from '../utils/accent'

function DriveField({
  title,
  description,
  initialLabel,
  onSave,
  onDetect
}: {
  title: string
  description: string
  initialLabel: string
  onSave: (label: string) => Promise<void>
  onDetect: (label: string) => Promise<string | null>
}): JSX.Element {
  const [label, setLabel] = useState(initialLabel)
  const [saved, setSaved] = useState(false)
  const [detected, setDetected] = useState<string | null | undefined>(undefined)

  useEffect(() => { setLabel(initialLabel) }, [initialLabel])

  async function handleSave(): Promise<void> {
    const trimmed = label.trim()
    if (!trimmed) return
    await onSave(trimmed)
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
    const path = await onDetect(trimmed)
    setDetected(path)
  }

  async function handleDetect(): Promise<void> {
    const trimmed = label.trim()
    if (!trimmed) return
    const path = await onDetect(trimmed)
    setDetected(path)
  }

  return (
    <section className={styles.section}>
      <h2 className={styles.sectionTitle}>{title}</h2>
      <p className={styles.sectionDesc}>{description}</p>
      <div className={styles.row}>
        <input
          className={styles.input}
          type="text"
          value={label}
          onChange={(e) => { setLabel(e.target.value); setDetected(undefined); setSaved(false) }}
          placeholder="e.g. VAULT"
          spellCheck={false}
        />
        <button className={styles.btn} onClick={handleSave}>{saved ? 'Saved' : 'Save'}</button>
        <button className={styles.btnSecondary} onClick={handleDetect}>Detect</button>
      </div>
      {detected !== undefined && (
        <p className={detected ? styles.statusOk : styles.statusError}>
          {detected ? `Found at ${detected}` : `Drive not found — is it plugged in?`}
        </p>
      )}
    </section>
  )
}

// ─── Keyboard binding editor ──────────────────────────────────────────────────

function webEventToMpvKey(e: KeyboardEvent): string {
  const MPV_NAMES: Record<string, string> = {
    ArrowRight: 'RIGHT', ArrowLeft: 'LEFT', ArrowUp: 'UP', ArrowDown: 'DOWN',
    ' ': 'SPACE', Enter: 'ENTER', Escape: 'ESC', Backspace: 'BS', Tab: 'TAB',
  }
  const base = MPV_NAMES[e.key] ?? e.key
  if (e.shiftKey) return `SHIFT+${base}`
  if (e.ctrlKey)  return `CTRL+${base}`
  return base
}

function keyBadges(binding: KeyboardBinding): string[] {
  const key = binding.key
  if (binding.context === 'mpv') {
    return key.split('+').map((k) => {
      if (k === 'RIGHT') return '→'
      if (k === 'LEFT')  return '←'
      if (k === 'UP')    return '↑'
      if (k === 'DOWN')  return '↓'
      if (k === 'SPACE') return 'Space'
      if (k === 'ENTER') return 'Enter'
      if (k === 'ESC')   return 'Esc'
      if (k === 'SHIFT') return 'Shift'
      if (k === 'CTRL')  return 'Ctrl'
      return k.length === 1 ? k.toUpperCase() : k
    })
  }
  if (key === ' ')           return ['Space']
  if (key === 'ArrowRight')  return ['→']
  if (key === 'ArrowLeft')   return ['←']
  if (key === 'ArrowUp')     return ['↑']
  if (key === 'ArrowDown')   return ['↓']
  return [key.length === 1 ? key.toUpperCase() : key]
}

function KeyboardBindings(): JSX.Element {
  const [bindings, setBindings] = useState<KeyboardBinding[] | null>(null)
  const [listening, setListening] = useState<string | null>(null)

  useEffect(() => {
    window.api.keyboard.getBindings().then(setBindings)
  }, [])

  useEffect(() => {
    if (!listening) return
    function onKey(e: KeyboardEvent): void {
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return
      e.preventDefault()
      if (e.key === 'Escape') { e.stopPropagation(); setListening(null); return }
      const binding = bindings?.find((b) => b.action === listening)
      if (!binding) { setListening(null); return }
      const newKey = binding.context === 'mpv' ? webEventToMpvKey(e) : e.key
      setBindings((prev) => {
        if (!prev) return prev
        const updated = prev.map((b) => b.action === listening ? { ...b, key: newKey } : b)
        window.api.keyboard.setBindings(updated)
        return updated
      })
      setListening(null)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [listening, bindings])

  function handleReset(): void {
    window.api.keyboard.resetBindings().then(setBindings)
  }

  if (!bindings) return <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>Loading…</p>

  const mpvBindings   = bindings.filter((b) => b.context === 'mpv')
  const musicBindings = bindings.filter((b) => b.context === 'music')

  function renderGroup(group: KeyboardBinding[], groupLabel: string): JSX.Element {
    return (
      <>
        <tr><td colSpan={3} className={styles.shortcutGroup}>{groupLabel}</td></tr>
        {group.map((b) => (
          <tr key={b.action} className={listening === b.action ? styles.listeningRow : ''}>
            <td className={styles.bindingAction}>{b.label}</td>
            <td className={styles.bindingButtonCell}>
              {listening === b.action
                ? <span className={styles.listeningPrompt}>Press a key…</span>
                : <div className={styles.shortcutKeys}>
                    {keyBadges(b).map((badge, i) => (
                      <kbd key={i} className={styles.keyBadge}>{badge}</kbd>
                    ))}
                  </div>
              }
            </td>
            <td className={styles.bindingRebindCell}>
              <button
                className={styles.btnSecondary}
                onClick={() => setListening(listening === b.action ? null : b.action)}
              >
                {listening === b.action ? 'Cancel' : 'Rebind'}
              </button>
            </td>
          </tr>
        ))}
      </>
    )
  }

  return (
    <div>
      <table className={styles.bindingTable}>
        <thead>
          <tr>
            <th>Action</th>
            <th>Key</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {renderGroup(mpvBindings, 'Video / Audio (MPV)')}
          {renderGroup(musicBindings, 'Music Player')}
        </tbody>
      </table>
      <button className={styles.btnReset} onClick={handleReset}>Reset to defaults</button>
    </div>
  )
}

// ─── Controller binding editor ────────────────────────────────────────────────

// Maps Web Gamepad API button index → MPV key name
const BUTTON_TO_MPV: Record<number, string> = {
  0: 'GAMEPAD_A',           1: 'GAMEPAD_B',
  2: 'GAMEPAD_X',           3: 'GAMEPAD_Y',
  4: 'GAMEPAD_LEFTSHOULDER', 5: 'GAMEPAD_RIGHTSHOULDER',
  6: 'GAMEPAD_LEFTTRIGGER',  7: 'GAMEPAD_RIGHTTRIGGER',
  8: 'GAMEPAD_BACK',         9: 'GAMEPAD_START',
  10: 'GAMEPAD_LEFTSTICK',  11: 'GAMEPAD_RIGHTSTICK',
  12: 'GAMEPAD_DPAD_UP',    13: 'GAMEPAD_DPAD_DOWN',
  14: 'GAMEPAD_DPAD_LEFT',  15: 'GAMEPAD_DPAD_RIGHT',
}

// Axis index, positive direction, MPV key name
const AXIS_TO_MPV: [number, number, string][] = [
  [0, -1, 'GAMEPAD_LSTICK_LEFT'],  [0, 1, 'GAMEPAD_LSTICK_RIGHT'],
  [1, -1, 'GAMEPAD_LSTICK_UP'],    [1, 1, 'GAMEPAD_LSTICK_DOWN'],
  [2, -1, 'GAMEPAD_RSTICK_LEFT'],  [2, 1, 'GAMEPAD_RSTICK_RIGHT'],
  [3, -1, 'GAMEPAD_RSTICK_UP'],    [3, 1, 'GAMEPAD_RSTICK_DOWN'],
]

const BUTTON_LABEL: Record<string, string> = {
  GAMEPAD_A: 'A',                  GAMEPAD_B: 'B',
  GAMEPAD_X: 'X',                  GAMEPAD_Y: 'Y',
  GAMEPAD_START: 'Start',          GAMEPAD_BACK: 'Back',
  GAMEPAD_LEFTSHOULDER: 'LB',      GAMEPAD_RIGHTSHOULDER: 'RB',
  GAMEPAD_LEFTTRIGGER: 'LT',       GAMEPAD_RIGHTTRIGGER: 'RT',
  GAMEPAD_DPAD_UP: 'D↑',          GAMEPAD_DPAD_DOWN: 'D↓',
  GAMEPAD_DPAD_LEFT: 'D←',        GAMEPAD_DPAD_RIGHT: 'D→',
  GAMEPAD_LSTICK_LEFT: 'LS←',     GAMEPAD_LSTICK_RIGHT: 'LS→',
  GAMEPAD_LSTICK_UP: 'LS↑',       GAMEPAD_LSTICK_DOWN: 'LS↓',
  GAMEPAD_RSTICK_LEFT: 'RS←',     GAMEPAD_RSTICK_RIGHT: 'RS→',
  GAMEPAD_RSTICK_UP: 'RS↑',       GAMEPAD_RSTICK_DOWN: 'RS↓',
  GAMEPAD_LEFTSTICK: 'L3',         GAMEPAD_RIGHTSTICK: 'R3',
  none: '—',
}

function detectInput(): string | null {
  const gp = navigator.getGamepads()[0]
  if (!gp) return null
  for (let i = 0; i < gp.buttons.length; i++) {
    if (gp.buttons[i].pressed && BUTTON_TO_MPV[i]) return BUTTON_TO_MPV[i]
  }
  for (const [axis, dir, key] of AXIS_TO_MPV) {
    const v = gp.axes[axis] ?? 0
    if (dir === -1 && v < -0.7) return key
    if (dir ===  1 && v >  0.7) return key
  }
  return null
}

function ControllerBindings(): JSX.Element {
  const [bindings, setBindings] = useState<ControllerBinding[] | null>(null)
  const [listening, setListening] = useState<string | null>(null)

  useEffect(() => {
    window.api.controller.getBindings().then(setBindings)
  }, [])

  // Gamepad capture loop — active only while listening for a rebind
  useEffect(() => {
    if (!listening) return
    let initDone = false
    let prevInput: string | null = null

    const interval = setInterval(() => {
      const detected = detectInput()
      if (!initDone) {
        prevInput = detected  // Snapshot held state so we don't re-fire it
        initDone = true
        return
      }
      if (detected !== null && detected !== prevInput) {
        setBindings((prev) => {
          if (!prev) return prev
          const updated = prev.map((b) => b.action === listening ? { ...b, button: detected } : b)
          window.api.controller.setBindings(updated)
          return updated
        })
        setListening(null)
      } else if (detected === null) {
        prevInput = null
      }
    }, 50)

    return () => clearInterval(interval)
  }, [listening])

  function handleReset(): void {
    window.api.controller.resetBindings().then(setBindings)
  }

  if (!bindings) return <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>Loading…</p>

  return (
    <div>
      <table className={styles.bindingTable}>
        <thead>
          <tr>
            <th>Action</th>
            <th>Button</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {bindings.map((b) => (
            <tr key={b.action} className={listening === b.action ? styles.listeningRow : ''}>
              <td className={styles.bindingAction}>{b.label}</td>
              <td className={styles.bindingButtonCell}>
                {listening === b.action
                  ? <span className={styles.listeningPrompt}>Press a button…</span>
                  : <kbd className={styles.keyBadge}>{BUTTON_LABEL[b.button] ?? b.button}</kbd>
                }
              </td>
              <td className={styles.bindingRebindCell}>
                <button
                  className={styles.btnSecondary}
                  onClick={() => setListening(listening === b.action ? null : b.action)}
                >
                  {listening === b.action ? 'Cancel' : 'Rebind'}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className={styles.btnReset} onClick={handleReset}>
        Reset to defaults
      </button>
    </div>
  )
}


function ColorSetting({ label, settingsKey, cssVar, defaultColor, applyFn }: {
  label: string
  settingsKey: string
  cssVar: string
  defaultColor: string
  applyFn?: (hex: string) => void
}): JSX.Element {
  const [current, setCurrent] = useState(defaultColor)

  useEffect(() => {
    window.api.settings.get(settingsKey, defaultColor).then(setCurrent)
  }, [])

  function apply(hex: string): void {
    setCurrent(hex)
    if (applyFn) applyFn(hex)
    else applyColor(cssVar, hex)
    window.api.settings.set(settingsKey, hex)
  }

  return (
    <div className={styles.colorRow}>
      <span className={styles.colorRowLabel}>{label}</span>
      <div className={styles.swatches}>
        {ACCENT_PRESETS.map((hex) => (
          <button
            key={hex}
            className={`${styles.swatch} ${current.toLowerCase() === hex.toLowerCase() ? styles.swatchActive : ''}`}
            style={{ background: hex }}
            onClick={() => apply(hex)}
            title={hex}
          />
        ))}
        <label className={styles.colorInputLabel} title="Custom colour">
          <input
            type="color"
            value={current}
            onChange={(e) => apply(e.target.value)}
          />
        </label>
      </div>
    </div>
  )
}

function YouTubeCookies(): JSX.Element {
  const [status, setStatus] = useState<YouTubeCookieStatus | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  useEffect(() => {
    window.api.youtube.getCookieStatus().then(setStatus)
  }, [])

  async function handleRefresh(): Promise<void> {
    setRefreshing(true)
    try {
      const next = await window.api.youtube.refreshCookies()
      setStatus(next)
    } finally {
      setRefreshing(false)
    }
  }

  function fmtDate(unixSec: number | null): string {
    if (!unixSec) return '—'
    return new Date(unixSec * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {status === null ? (
        <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>Loading…</p>
      ) : !status.exists ? (
        <p className={styles.statusError}>No cookies file yet. Click Refresh to sign in.</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, color: 'var(--text-secondary)' }}>
          <span>Refreshed: {fmtDate(status.refreshedAt)}</span>
          <span>
            Auth expires: {fmtDate(status.expiresAt)}
            {status.daysRemaining !== null && (
              <span style={{
                color: status.daysRemaining < 14 ? 'var(--danger, #e57373)'
                     : status.daysRemaining < 60 ? 'var(--accent, #e8b44b)'
                     : 'var(--text-muted)',
                marginLeft: 8
              }}>
                ({status.daysRemaining < 0 ? `expired ${-status.daysRemaining}d ago` : `${status.daysRemaining}d left`})
              </span>
            )}
          </span>
        </div>
      )}
      <button className={styles.btn} onClick={handleRefresh} disabled={refreshing} style={{ width: 'fit-content' }}>
        {refreshing ? 'Waiting for sign-in…' : status?.exists ? 'Refresh cookies' : 'Sign in & save cookies'}
      </button>
      {refreshing && (
        <p style={{ color: 'var(--text-muted)', fontSize: 12, margin: 0 }}>
          A browser window has opened. Sign in to YouTube, then close it.
        </p>
      )}
    </div>
  )
}

/** Vault Pad's controller add-on (main/padAddon.ts): every emulator it serves and every game it is on for. */
function ControllerAddon(): JSX.Element {
  const [entries, setEntries] = useState<PadAddonEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)   // entry key, or 'all'
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const load = async (): Promise<void> => {
    const r = await window.api.padAddon.list()
    if (r.ok) { setEntries(r.entries); setError(null) } else setError(r.error)
  }
  useEffect(() => { void load() }, [])

  const keptText = (kept: { file: string; why: string }[]): string => kept.map((k) => `${k.file} was kept: ${k.why}.`).join(' ')

  async function set(e: PadAddonEntry, on: boolean): Promise<void> {
    setBusy(true)
    setMessage(null)
    const r = e.kind === 'game' ? await window.api.padAddon.setGame(e.key, on) : await window.api.padAddon.setEmulator(e.key, on)
    setBusy(false)
    setConfirming(null)
    if (!r.ok) setMessage(r.error)
    else setMessage(r.kept.length ? keptText(r.kept) : `${e.label}: ${on ? 'on' : 'off'}.`)
    await load()
  }

  async function removeAll(): Promise<void> {
    setBusy(true)
    const r = await window.api.padAddon.removeAll()
    setBusy(false)
    setConfirming(null)
    if (!r.ok) setMessage(r.error)
    else setMessage(`Removed ${r.removed.length} file${r.removed.length === 1 ? '' : 's'}.${r.kept.length ? ' ' + keptText(r.kept) : ''}`)
    await load()
  }

  if (error) return <p className={styles.statusError}>{error}</p>
  if (!entries) return <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>Loading…</p>
  const onCount = entries.filter((e) => e.status.on).length
  const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 12, padding: '9px 0', borderTop: '1px solid rgba(255,255,255,0.06)' }
  const small: React.CSSProperties = { fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.4, overflowWrap: 'anywhere' }
  const pill = (on: boolean): React.CSSProperties => ({
    fontSize: 10, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', padding: '2px 6px', borderRadius: 4,
    background: on ? 'rgba(90,191,106,0.16)' : 'rgba(255,255,255,0.07)', color: on ? '#6fd17e' : 'var(--text-secondary)'
  })

  return (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      {entries.map((e) => (
        <div key={`${e.kind}:${e.key}`} style={row}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, flex: 1, minWidth: 0 }}>
            <span style={{ fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
              {e.label} <span style={pill(e.status.on)}>{e.status.on ? 'On' : 'Off'}</span>
              {e.kind === 'game' && <span style={{ ...small, fontWeight: 400 }}>game</span>}
            </span>
            {confirming === e.key ? (
              <>
                {e.status.files.map((f) => <span key={f} style={small}>Adds <code>{f.split('/').pop()}</code> to <code>{f.split('/').slice(0, -1).join('/')}</code></span>)}
                {e.status.warnings.map((w) => <span key={w} style={{ ...small, color: '#ffb52e' }}>{w}</span>)}
              </>
            ) : (
              <span style={small}>
                {!e.installed ? 'Not on the drive.'
                  : e.status.on ? e.status.files.join(', ')
                    : e.status.problems.length ? e.status.problems.join(' ') : `Would add ${e.status.files.join(', ')}`}
              </span>
            )}
          </div>
          {confirming === e.key ? (
            <div style={{ display: 'flex', gap: 8 }}>
              <button className={styles.btnSecondary} onClick={() => setConfirming(null)} disabled={busy}>Cancel</button>
              <button className={styles.btn} onClick={() => void set(e, true)} disabled={busy}>Add</button>
            </div>
          ) : e.status.on ? (
            <button className={styles.btnSecondary} onClick={() => void set(e, false)} disabled={busy}>Turn off</button>
          ) : (
            <button className={styles.btn} onClick={() => { setMessage(null); setConfirming(e.key) }}
              disabled={busy || !e.installed || e.status.problems.length > 0}>Turn on</button>
          )}
        </div>
      ))}
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <span style={small}>{message ?? `On for ${onCount} of these. Games are added from their launch window.`}</span>
        {confirming === 'all' ? (
          <div style={{ display: 'flex', gap: 8 }}>
            <button className={styles.btnSecondary} onClick={() => setConfirming(null)} disabled={busy}>Cancel</button>
            <button className={styles.btn} onClick={() => void removeAll()} disabled={busy}>Remove {onCount}</button>
          </div>
        ) : (
          <button className={styles.btnSecondary} onClick={() => setConfirming('all')} disabled={busy || onCount === 0}>Remove from all</button>
        )}
      </div>
    </div>
  )
}

function HwdecSelector(): JSX.Element {
  const [value, setValue] = useState('off')

  useEffect(() => {
    window.api.settings.get('hwdec', 'off').then(setValue)
  }, [])

  function handleChange(e: React.ChangeEvent<HTMLSelectElement>): void {
    setValue(e.target.value)
    window.api.settings.set('hwdec', e.target.value)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <select className={styles.select} value={value} onChange={handleChange}>
        <option value="off">Off — software decoding (safest)</option>
        <option value="auto-safe">Auto-safe — GPU if stable codec</option>
        <option value="auto">Auto — GPU for all codecs</option>
      </select>
      <p className={styles.selectHint}>
        Takes effect on the next video you open. If video looks corrupted, switch back to Off.
      </p>
    </div>
  )
}

export default function SettingsPage(): JSX.Element {
  const { libraryLabel, setLibrary } = useAppStore()

  const [backupLabelInit, setBackupLabelInit] = useState('')

  useEffect(() => {
    window.api.sync.getBackupLabel().then((label) => {
      if (label) setBackupLabelInit(label)
    })
  }, [])

  async function saveLibraryLabel(label: string): Promise<void> {
    await window.api.library.setLabel(label)
    const path = await window.api.library.findDrive(label)
    setLibrary(label, path)
  }

  return (
    <PageShell title="Settings">
      <div className={styles.sections}>

        <DriveField
          title="Media Drive"
          description="The volume label of your main SSD. Set this label on your drive once and the app will find it on any computer."
          initialLabel={libraryLabel ?? ''}
          onSave={saveLibraryLabel}
          onDetect={(label) => window.api.library.findDrive(label)}
        />

        <DriveField
          title="Cold Store Drive"
          description="The volume label of your backup/archive drive. Set this label on the HDD once and the app will find it whenever it's plugged in. Used by the Storage page for archiving and restoring media."
          initialLabel={backupLabelInit}
          onSave={async (label) => { await window.api.sync.setBackupLabel(label); setBackupLabelInit(label) }}
          onDetect={(label) => window.api.sync.findDrive(label)}
        />

        {/* Colours */}
        <section className={`${styles.section} ${styles.sectionFull}`}>
          <h2 className={styles.sectionTitle}>Colours</h2>
          <p className={styles.sectionDesc}>Customise the colour of individual interface elements. Each setting has 8 presets or a custom colour picker.</p>
          <div className={styles.colorGrid}>
            <ColorSetting label="Accent" settingsKey="accentColor" cssVar="--accent" defaultColor={DEFAULT_ACCENT} applyFn={applyAccentColor} />
            <ColorSetting label="Last Watched / Read pill" settingsKey="pillLastWatched" cssVar="--pill-last-watched" defaultColor={DEFAULT_PILL_LAST_WATCHED} />
            <ColorSetting label="Extras pill" settingsKey="pillExtra" cssVar="--pill-extra" defaultColor={DEFAULT_PILL_EXTRA} />
            <ColorSetting label="Sidebar active item" settingsKey="sidebarActive" cssVar="--sidebar-active" defaultColor={DEFAULT_SIDEBAR_ACTIVE} />
            <ColorSetting label="Episode badge" settingsKey="episodeBadge" cssVar="--episode-badge" defaultColor={DEFAULT_EPISODE_BADGE} />
            <ColorSetting label="Music progress bar" settingsKey="musicProgress" cssVar="--music-progress" defaultColor={DEFAULT_MUSIC_PROGRESS} />
            <ColorSetting label="Movie genre pill" settingsKey="genrePill" cssVar="--genre-pill" defaultColor={DEFAULT_GENRE_PILL} />
          </div>
        </section>

        {/* Controller add-on (Vault Pad), Windows only */}
        {window.api.platform === 'win32' && (
          <section className={`${styles.section} ${styles.sectionFull}`}>
            <h2 className={styles.sectionTitle}>Controller Add-on</h2>
            <p className={styles.sectionDesc}>
              Lets any controller (PlayStation, Switch, Steam Controller...) work in emulators and PC games, as an Xbox
              controller, with no Steam and nothing installed: Vault adds one file beside the program. It never replaces
              a file, removes only its own, and keeps its copies up to date when you launch. Turn it on or off for a game
              from its launch window, or here once it is on. Close a game before turning its add-on off.
            </p>
            <ControllerAddon />
          </section>
        )}

        {/* Left column: Keyboard Shortcuts + Hardware Decoding stacked */}
        <div className={styles.columnStack}>
          <section className={styles.section}>
            <h2 className={styles.sectionTitle}>Keyboard Shortcuts</h2>
            <p className={styles.sectionDesc}>Keyboard bindings active during video/audio playback and in the music player. Click Rebind, then press the key you want to assign. Press Escape to cancel.</p>
            <KeyboardBindings />
          </section>

          <section className={styles.section}>
            <h2 className={styles.sectionTitle}>YouTube Cookies</h2>
            <p className={styles.sectionDesc}>
              Some YouTube videos (age-restricted, bot-checked) refuse to download without signing in.
              Click below to open a sign-in window; cookies are saved to the drive and reused for future downloads.
              Refresh every few months when YouTube logs you out.
            </p>
            <YouTubeCookies />
          </section>

          <section className={styles.section}>
            <h2 className={styles.sectionTitle}>Video Playback</h2>
            <AutoplayToggle noun="episode" detailed />
            <p className={styles.sectionDesc} style={{ marginTop: 16 }}>Hardware decoding: offload video decoding to your GPU. Reduces CPU usage for high-bitrate or 4K content.</p>
            <HwdecSelector />
          </section>
        </div>

        {/* Right column: Controller Bindings */}
        <section className={styles.section}>
          <h2 className={styles.sectionTitle}>Controller Bindings</h2>
          <p className={styles.sectionDesc}>Customize which gamepad buttons control MPV during playback. Click Rebind, then press the button you want to assign.</p>
          <ControllerBindings />
        </section>


      </div>
    </PageShell>
  )
}
