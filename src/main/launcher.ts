import { spawn } from 'child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { basename, dirname, extname, join } from 'path'
import { getBindings, toMpvKey, type ControllerBinding } from './controllerBindings'
import { getKeyboardBindings } from './keyboardBindings'
import { buildSkipSegmentLua } from './skipSegmentLua'
import { buildProgressLua } from './playbackProgress'
import { startPlaytimeSession } from './playtime'
import { ensureSaveLinks } from './saveLinks'
import { restoreRegistrySettings } from './registrySettings'
import { prepareGameSession, watchGameSession, abandonGameSession } from './gameSessions'
import { MAC_WINE_PREFIX, MAC_WINE_BIN, MAC_GPTK_DYLD_PATHS } from './winePrefix'
import { vaultPadEnvFor } from './vaultPadLaunch'
import { emulatorExeName, emulatorOverride } from './emulatorChoice'
import { refreshAddon } from './padAddonHost'
import { getDataPath } from './database'
import { CONTROLLER_MAPS_FILE, controllerMapEnv } from './controllerMapStore'

// ─── Emulator map ─────────────────────────────────────────────────────────────

const PLATFORM_EMULATOR: Record<string, string> = {
  n64:      'gopher64',
  gamecube: 'dolphin',
  wii:      'dolphin',
  xbox:     'xemu',
  xbox360:  'xenia',
  ps4:      'shadps4',
  gba:      'mgba',
  nds:      'melonds',
  snes:     'snes9x',
  gb:       'mgba',
  gbc:      'mgba',
  mame:     'mame'
}

function platformFolder(): string {
  if (process.platform === 'win32') return 'windows'
  if (process.platform === 'darwin') return 'mac'
  return 'linux'
}

const EMULATOR_SUBDIR: Partial<Record<string, string>> = {
  dolphin: 'Dolphin-x64',
}

// Mac emulators distribute as `.app` bundles; the real binary lives inside.
// Map<emulator-name, path-within-emulators/<name>/mac/>. Same pattern as mpv
// (see getMpvPath). If an emulator isn't listed here, falls back to the
// raw-binary layout used by Linux.
const MAC_EMULATOR_BUNDLE: Partial<Record<string, string>> = {
  mgba:     'mGBA.app/Contents/MacOS/mGBA',
  dolphin:  'Dolphin.app/Contents/MacOS/Dolphin',
  melonds:  'melonDS.app/Contents/MacOS/melonDS',
  snes9x:   'Snes9x.app/Contents/MacOS/Snes9x',
  gopher64: 'Gopher64.app/Contents/MacOS/gopher64',
  shadps4:  'shadps4.app/Contents/MacOS/shadps4',
  xemu:     'xemu.app/Contents/MacOS/xemu',
  // MAME is a true CLI on macOS (Homebrew or self-build) — falls through to raw binary.
}

export function getEmulatorPath(driveRoot: string, name: string): string {
  const base = join(driveRoot, 'emulators', name, platformFolder())

  if (process.platform === 'darwin') {
    const bundlePath = MAC_EMULATOR_BUNDLE[name]
    if (bundlePath) return join(base, bundlePath)
    return join(base, name) // CLI emulator (mame)
  }

  const ext = process.platform === 'win32' ? '.exe' : ''
  const sub = EMULATOR_SUBDIR[name]
  const exeName = emulatorExeName(name)
  return sub ? join(base, sub, `${exeName}${ext}`) : join(base, `${name}${ext}`)
}

// ─── MPV config builders ──────────────────────────────────────────────────────

function buildMpvConf(hwdec: string): string {
  return `\
# Player config
osd-font-size=32
osd-border-size=1.5
osd-bar-w=95
osd-bar-h=2
# Replace mpv's built-in OSC with uosc (vendored under scripts/uosc/).
# Without this, both bars try to render and you get a double UI.
osc=no
# Enable SDL2 gamepad input
input-gamepad=yes
# Hardware decoding
hwdec=${hwdec}
`
}

const MPV_KEY_COMMANDS: Record<string, string> = {
  'mpv-seek-fwd-10': 'seek 10',
  'mpv-seek-bwd-10': 'seek -10',
  'mpv-seek-fwd-3':  'seek 3',
  'mpv-seek-bwd-3':  'seek -3',
}

function buildInputConf(controllerBindings: ControllerBinding[]): string {
  const kbBindings = getKeyboardBindings()
  const keyboardLines = kbBindings
    .filter((b) => b.context === 'mpv' && MPV_KEY_COMMANDS[b.action])
    .map((b) => `${b.key.padEnd(23)} ${MPV_KEY_COMMANDS[b.action]}`)
    .join('\n')

  const gamepadLines = controllerBindings
    .filter((b) => !b.isLua && b.button !== 'none')
    .map((b) => `${toMpvKey(b.button).padEnd(23)} ${b.command}`)
    .join('\n')

  return `\
# ── Keyboard ────────────────────────────────────────────────────────────────
${keyboardLines}

# ── Gamepad ──────────────────────────────────────────────────────────────────
${gamepadLines}
`
}

function buildLuaScript(
  subtitleButton: string,
  subtitleKey: string,
  controllerBindings: ControllerBinding[]
): string {
  const gamepadBinding = subtitleButton !== 'none'
    ? `mp.add_key_binding('${subtitleButton}', 'sub-english-cycle-gamepad', toggle_english_sub)\n`
    : ''

  // Every gamepad key this config binds, so the focus guard below neutralises
  // exactly those and nothing else.
  const guarded = [
    ...controllerBindings.filter((b) => b.button !== 'none').map((b) => toMpvKey(b.button)),
    ...(subtitleButton !== 'none' ? [subtitleButton] : [])
  ]
  const keyList = [...new Set(guarded)].map((k) => `'${k}'`).join(', ')

  return `\
-- Auto-select English subtitles on file load.
-- Overrides 'j' to toggle only between English and off.
--
-- Anime releases frequently ship multiple English tracks — a "Signs & Songs"
-- track for on-screen text only and a "Full Subtitles" track for dialogue.
-- The first-match approach picked whichever the muxer ordered first, often
-- Signs & Songs. Score each English track by title/flag signals and pick the
-- highest scorer, so Full Subtitles wins when both exist.
local function score_track(title, forced, is_default)
  local score = 100
  local t = (title or ''):lower()
  if t:find('sign') or t:find('song') then score = score - 50 end
  if t:find('full') or t:find('dialog') then score = score + 30 end
  if t:find('commentary') then score = score - 80 end
  if t:find('sdh') or t:find('hearing') then score = score - 20 end
  if forced then score = score - 50 end
  if is_default then score = score + 10 end
  return score
end

local function find_english_sid()
  local count = mp.get_property_number('track-list/count', 0)
  local best_id, best_score = nil, -math.huge
  for i = 0, count - 1 do
    local t = mp.get_property(string.format('track-list/%d/type', i))
    if t == 'sub' then
      local lang  = (mp.get_property(string.format('track-list/%d/lang', i))  or ''):lower()
      local title =  mp.get_property(string.format('track-list/%d/title', i)) or ''
      -- Some tracks lack a lang code but declare English in the title (fansub muxes).
      local is_english = lang:match('^en') or title:lower():find('english')
      if is_english then
        local forced     = mp.get_property_bool(string.format('track-list/%d/forced', i), false)
        local is_default = mp.get_property_bool(string.format('track-list/%d/default', i), false)
        local score      = score_track(title, forced, is_default)
        if score > best_score then
          best_score = score
          best_id    = mp.get_property_number(string.format('track-list/%d/id', i))
        end
      end
    end
  end
  return best_id
end

mp.register_event('file-loaded', function()
  local sid = find_english_sid()
  if sid then
    mp.set_property('sid', tostring(sid))
  else
    mp.set_property('sid', 'no')
  end
end)

local function toggle_english_sub()
  local current = mp.get_property('sid')
  if current == 'no' then
    local sid = find_english_sid()
    if sid then
      mp.set_property('sid', tostring(sid))
      mp.osd_message('Subtitles: English')
    else
      mp.osd_message('No English subtitles available')
    end
  else
    mp.set_property('sid', 'no')
    mp.osd_message('Subtitles: Off')
  end
end

mp.add_key_binding('${subtitleKey}', 'sub-english-cycle', toggle_english_sub)
${gamepadBinding}
-- ── Release the controller while mpv is not the focused window ──────────────
--
-- mpv's gamepad support runs through SDL2, which reads the device at OS level
-- and has no notion of window focus. A player left open behind something else
-- therefore kept acting on the pad while it was driving a game - most visibly
-- D-pad up, which is bound to volume.
--
-- Two mechanisms, because one of them cannot be verified from here: clearing
-- input-gamepad should stop SDL reading at all, but whether mpv tears the
-- reader down at runtime rather than only honouring the option at startup is
-- not something this script can confirm. The forced no-op bindings guarantee
-- the keys do nothing either way, since forced bindings outrank input.conf.
local GUARDED_KEYS = { ${keyList} }
local released = false

local function release_pad()
  if released then return end
  released = true
  mp.set_property('input-gamepad', 'no')
  for _, k in ipairs(GUARDED_KEYS) do
    mp.add_forced_key_binding(k, 'vault-unfocused-' .. k, function() end)
  end
end

local function reclaim_pad()
  if not released then return end
  released = false
  for _, k in ipairs(GUARDED_KEYS) do
    mp.remove_key_binding('vault-unfocused-' .. k)
  end
  mp.set_property('input-gamepad', 'yes')
end

-- focused is nil until a window exists, so act only on an explicit value.
mp.observe_property('focused', 'bool', function(_, focused)
  if focused == false then
    release_pad()
  elseif focused == true then
    reclaim_pad()
  end
end)
`
}

function getMpvPath(driveRoot: string): string {
  if (process.platform === 'darwin') {
    return join(driveRoot, 'players', 'mpv', 'mac', 'mpv.app', 'Contents', 'MacOS', 'mpv')
  }
  const ext = process.platform === 'win32' ? '.exe' : ''
  return join(driveRoot, 'players', 'mpv', platformFolder(), `mpv${ext}`)
}

// Returns a path to a bundled tool, falling back to the bare command name (PATH lookup).
// On Mac, the still-grabber needs ffmpeg and a stock Mac has none on PATH, so the
// DMG ships one inside the .app Resources folder as a last-resort fallback. The
// drive copy still wins when present — the drive stays the source of truth.
export function getToolPath(driveRoot: string, toolName: string): string {
  const ext = process.platform === 'win32' ? '.exe' : ''
  const bundled = join(driveRoot, 'players', 'mpv', platformFolder(), `${toolName}${ext}`)
  if (existsSync(bundled)) return bundled
  if (process.platform === 'darwin') {
    const inApp = join(process.resourcesPath, toolName)
    if (existsSync(inApp)) return inApp
  }
  return toolName
}

function ensureMpvConfig(mpvExePath: string, hwdec: string): string {
  const bindings = getBindings()
  const kbBindings = getKeyboardBindings()
  const subtitleButton = toMpvKey(bindings.find((b) => b.action === 'subtitles')?.button ?? 'GAMEPAD_Y')
  const subtitleKey = kbBindings.find((b) => b.action === 'mpv-subtitles')?.key ?? 'j'
  const skipKey = kbBindings.find((b) => b.action === 'mpv-skip-segment')?.key ?? 's'
  const skipButton = toMpvKey(bindings.find((b) => b.action === 'skip-segment')?.button ?? 'none')

  const configDir = join(dirname(mpvExePath), 'portable_config')
  const configFile = join(configDir, 'mpv.conf')
  mkdirSync(join(configDir, 'scripts'), { recursive: true })
  writeFileSync(configFile, buildMpvConf(hwdec), 'utf-8')
  writeFileSync(join(configDir, 'input.conf'), buildInputConf(bindings), 'utf-8')
  writeFileSync(join(configDir, 'scripts', 'sub-english.lua'), buildLuaScript(subtitleButton, subtitleKey, bindings), 'utf-8')
  writeFileSync(join(configDir, 'scripts', 'skip-segment.lua'), buildSkipSegmentLua(skipKey, skipButton), 'utf-8')
  writeFileSync(join(configDir, 'scripts', 'vault-progress.lua'), buildProgressLua(), 'utf-8')
  // Remove legacy skip-intro.lua so its 'C' button doesn't appear alongside ours.
  rmSync(join(configDir, 'scripts', 'skip-intro.lua'), { force: true })
  return configFile
}

// ─── Spawn helpers ────────────────────────────────────────────────────────────

function spawnDetached(exe: string, args: string[], extraEnv: Record<string, string> = {}): void {
  const opts = {
    cwd: dirname(exe),
    detached: true,
    stdio: 'ignore' as const,
    // with Vault Pad's XInput library beside the program, what it needs to see its controllers
    env: { ...process.env, ...vaultPadEnvFor(exe), ...extraEnv }
  }
  if (process.platform === 'win32') {
    // Shell-wrap to dodge EACCES from CreateProcess on exFAT removable drives.
    // `start ""` hands foreground rights to the spawned process; without it,
    // mpv/emulators come up behind whatever else has focus.
    const quoted = [exe, ...args].map(a => `"${a}"`).join(' ')
    const child = spawn(`start "" ${quoted}`, [], { ...opts, shell: true })
    child.unref()
  } else {
    const child = spawn(exe, args, opts)
    child.unref()
  }
}

export function openWithSystem(filePath: string): void {
  const cmd =
    process.platform === 'win32' ? 'start' :
    process.platform === 'darwin' ? 'open' :
    'xdg-open'

  const child = spawn(cmd, [filePath], {
    shell: true,
    detached: true,
    stdio: 'ignore'
  })
  child.unref()
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * driveRoot is the resolved path to the VAULT drive (e.g. "E:\").
 * It is resolved in ipc.ts via findDriveByLabel so launcher.ts has
 * no dependency on the database or drive detection logic.
 */
export interface ResumeOptions {
  /** Seconds to start playback at. */
  startSeconds?: number
  /** File for vault-progress.lua to record the playhead in; omit to not track. */
  progressFile?: string
  /**
   * Play several videos back to back in one window (playbackProgress.ts
   * writeQueue). Replaces filePath, startSeconds and progressFile: each
   * queued video carries its own.
   */
  queue?: { playlist: string; details: string; autoplay: boolean }
}

export function openVideo(filePath: string, driveRoot: string, hwdec = 'off', category?: string, resume: ResumeOptions = {}): void {
  const mpv = getMpvPath(driveRoot)
  if (existsSync(mpv)) {
    const configFile = ensureMpvConfig(mpv, hwdec)
    const configDir = dirname(configFile)
    const langArgs = category === 'anime'
      ? ['--alang=ja,jpn,jp', '--slang=en,eng']
      : []
    // Windows mpv auto-discovers portable_config next to mpv.exe, so --include is enough.
    // Mac/Linux builds don't have that convention — point mpv at the config dir explicitly
    // so input.conf and scripts/ load.
    const configArg = process.platform === 'win32'
      ? `--include=${configFile}`
      : `--config-dir=${configDir}`
    if (resume.queue) {
      // One window for the whole queue. mpv opens the next file while this
      // one plays, so moving on is a cut, not a reload. With autoplay off it
      // holds at the end of each file, where vault-progress.lua closes it.
      const q = resume.queue
      spawnDetached(mpv, [
        '--fullscreen', configArg, ...langArgs,
        '--prefetch-playlist=yes',
        ...(q.autoplay ? [] : ['--keep-open=always']),
        `--script-opts=vault-queue=${q.details}`,
        `--playlist=${q.playlist}`
      ])
      return
    }
    const resumeArgs = [
      ...(resume.startSeconds && resume.startSeconds > 0 ? [`--start=${resume.startSeconds.toFixed(1)}`] : []),
      ...(resume.progressFile ? [`--script-opts=vault-progress-file=${resume.progressFile}`] : [])
    ]
    spawnDetached(mpv, ['--fullscreen', configArg, ...langArgs, ...resumeArgs, filePath])
  } else {
    openWithSystem(filePath)
  }
}

export function openAudio(filePath: string, driveRoot: string): void {
  const mpv = getMpvPath(driveRoot)
  if (existsSync(mpv)) {
    spawnDetached(mpv, [filePath])
  } else {
    openWithSystem(filePath)
  }
}

/** The emulator Vault starts a platform's games with on this OS (null: none). */
export function emulatorNameFor(platform: string): string | null {
  return emulatorOverride(platform, process.platform) ?? PLATFORM_EMULATOR[platform] ?? null
}

/** The game's controller map for Vault Pad's XInput add-on (main/controllerMap.ts), if it changes anything. */
function padMapEnv(driveRoot: string, filePath: string): Record<string, string> {
  if (process.platform !== 'win32') return {}
  try { return controllerMapEnv(driveRoot, filePath, getDataPath(CONTROLLER_MAPS_FILE)) } catch { return {} }
}

export function launchGame(filePath: string, platform: string, driveRoot: string): void {
  const padEnv = padMapEnv(driveRoot, filePath)
  // Backstop: startup already reconciles these, but a game launched on a PC
  // where the app was opened before the drive settled would otherwise write its
  // save to the host. Idempotent and cheap - a few lstat calls.
  try { ensureSaveLinks(driveRoot) } catch { /* never block a launch */ }

  if (platform === 'pc') {
    if (process.platform === 'win32') {
      // If this PC has the game itself (Steam), its own saves and settings are
      // set aside for the session so this copy uses the drive's. Throws, with
      // a message for the user, if they are in use: starting the game anyway
      // would write its progress into the PC's own saves.
      prepareGameSession(driveRoot, filePath)
      try {
        // Settings the game keeps in the registry travel as .reg files on the
        // drive: brought in before it starts, saved back once the session ends.
        try { restoreRegistrySettings(driveRoot, filePath) } catch { /* never block a launch */ }
        // the controller add-on, if on for this game, brought up to this Vault's version
        refreshAddon(driveRoot, { kind: 'game', exe: filePath })
        spawnDetached(filePath, [], padEnv)
      } catch (err) {
        abandonGameSession(filePath)
        throw err
      }
      startPlaytimeSession(filePath, basename(filePath))
      watchGameSession(driveRoot, filePath)
      return
    }
    if (process.platform === 'darwin') {
      // Launch Windows games through Heroic Games Launcher's bundled Game
      // Porting Toolkit runtime, into the shared "vault" Wine prefix. Heroic
      // itself is not involved at launch — we just reuse the files it ships.
      // Paths are shared with saveLinks.ts via winePrefix.ts; the error names
      // what to install if we don't find them.
      if (!existsSync(MAC_WINE_BIN)) {
        throw new Error(
          `Wine runtime not found. Install Heroic Games Launcher (brew install --cask heroic) ` +
          `and ensure the Game Porting Toolkit runtime is downloaded. Expected at ${MAC_WINE_BIN}.`
        )
      }
      if (!existsSync(MAC_WINE_PREFIX)) {
        throw new Error(
          `Mac Wine prefix not found at ${MAC_WINE_PREFIX}. Set it up (wineboot --init plus vcrun2019) ` +
          `before launching PC games on Mac.`
        )
      }
      // cwd=game folder matches what Windows does (spawnDetached above) and
      // what Explorer does on a double-click. Decima and other engines read
      // their localization archives from the current directory, so without it
      // every UI string shows as the raw id ("?launcher_play").
      //
      // WINEDLLOVERRIDES skips the Mono/Gecko install dialogs that would block
      // headless launches. WINEDEBUG=-all silences Wine's noisy stderr so Vault's
      // own logs stay useful. ROSETTA_ADVERTISE_AVX=1 asks Rosetta 2 to tell the
      // translated x86 code that the CPU supports AVX, AVX2, F16C and BMI1/2,
      // which several Windows games (Ghost of Tsushima, Horizon Forbidden West,
      // The Last of Us Part I) check for at startup and refuse without.
      // Verified on this Mac with an x86 CPUID probe: default leaf1.ecx was
      // 0x0298220f, with the var = 0x7ed8320f (AVX, F16C, XSAVE on) and
      // leaf7.ebx = 0x00000128 (BMI1, AVX2, BMI2 on).
      //
      // DYLD_FALLBACK_LIBRARY_PATH adds GPTK's external library folder, where
      // libd3dshared.dylib and D3DMetal.framework live. Wine's d3d12.so uses
      // `@loader_path` to find libd3dshared, which does not resolve by default.
      const child = spawn(MAC_WINE_BIN, [filePath], {
        cwd: dirname(filePath),
        env: {
          ...process.env,
          WINEPREFIX: MAC_WINE_PREFIX,
          WINEDLLOVERRIDES: 'mscoree=;mshtml=',
          WINEDEBUG: '-all',
          ROSETTA_ADVERTISE_AVX: '1',
          DYLD_FALLBACK_LIBRARY_PATH: process.env['DYLD_FALLBACK_LIBRARY_PATH']
            ? `${MAC_GPTK_DYLD_PATHS}:${process.env['DYLD_FALLBACK_LIBRARY_PATH']}`
            : MAC_GPTK_DYLD_PATHS
        },
        detached: true,
        stdio: 'ignore'
      })
      child.unref()
      // Playtime: pgrep -x cannot see GPTK-launched processes (hidden from the
      // process list by whatever Apple's launcher does), so we hand playtime the
      // wine child's PID instead. Checked with kill(0), which works regardless.
      startPlaytimeSession(filePath, basename(filePath), child.pid)
      return
    }
    throw new Error('PC games are supported on Windows and macOS only.')
  }

  const emulatorName = emulatorOverride(platform, process.platform) ?? PLATFORM_EMULATOR[platform]
  if (!emulatorName) {
    throw new Error(`No emulator configured for platform: ${platform}`)
  }

  // Xenia (Xbox 360) is Windows-only — no Mac/Linux build exists
  if (platform === 'xbox360' && process.platform !== 'win32') {
    throw new Error('Xbox 360 emulation via Xenia is only supported on Windows.')
  }

  const emulatorExe = getEmulatorPath(driveRoot, emulatorName)
  // the controller add-on, if on for this emulator, brought up to this Vault's version
  if (process.platform === 'win32') refreshAddon(driveRoot, { kind: 'emulator', name: emulatorName })
  if (!existsSync(emulatorExe)) {
    throw new Error(
      `Emulator not found at ${emulatorExe}. ` +
      `On this OS (${process.platform}), ${platform} games may not be supported.`
    )
  }

  if (platform === 'mame') {
    const romDir   = dirname(filePath)
    const gameName = basename(filePath, extname(filePath))
    // Don't use detached mode for MAME — it needs foreground focus for input to work
    const mameDir = dirname(emulatorExe)
    const cfgDir  = join(mameDir, 'cfg')
    const args = ['-rompath', romDir]
    // On macOS, -cfg_directory + -skip_gameinfo on the CLI together confuse
    // MAME 0.288's SDL build — one eats the game name and MAME falls into its
    // empty menu. Move the dir settings into a mame.ini next to the binary on
    // the drive and point MAME at it with -inipath instead; the ini is a
    // default and does not conflict with -skip_gameinfo on the CLI. The ini
    // sets cfg_directory, nvram_directory and the other output folders to
    // relative names, which MAME resolves against its working directory - so
    // MAME is started in its own folder below (high scores belong to the
    // hiscore plugin, which MAME 0.288 has no core option for).
    if (process.platform === 'darwin') {
      args.push('-inipath', mameDir)
    } else {
      args.push('-cfg_directory', cfgDir)
    }
    args.push('-skip_gameinfo')
    // The old 'osx' native keyboardprovider was removed when Mac MAME switched
    // to SDL; MAME 0.288 silently drops the next positional arg when it is
    // passed. Letting Mac default to auto works. Windows and Linux keep their
    // explicit values.
    if (process.platform === 'win32') args.push('-keyboardprovider', 'win32')
    else if (process.platform === 'linux') args.push('-keyboardprovider', 'x11')
    args.push(gameName)
    // Started in its own folder on the drive: MAME resolves every relative
    // output folder (nvram, inp, sta, snap, ... and the Mac ini's cfg) against
    // its working directory, which would otherwise be wherever Vault was
    // launched from - "/" for a Mac app opened from the Dock.
    const child = spawn(emulatorExe, args, { stdio: 'ignore', cwd: mameDir, env: { ...process.env, ...padEnv } })
    child.unref()
    startPlaytimeSession(filePath, basename(emulatorExe))
    return
  }

  if (platform === 'xbox') {
    // xemu picks up xemu.toml next to xemu.exe; cwd ensures the relative bootrom/flashrom/hdd paths resolve.
    spawnDetached(emulatorExe, ['-dvd_path', filePath], padEnv)
    startPlaytimeSession(filePath, basename(emulatorExe))
    return
  }

  if (platform === 'ps4') {
    // shadPS4 installs games into <emuDir>/user/games/<TitleID>/. The Vault rom
    // is a marker file whose basename is the title ID (e.g. roms/ps4/Bloodborne/CUSA03173.shadps4).
    // We launch the SDL backend directly with the eboot path so the qtlauncher
    // never opens — that avoids the Qt UI-thread "Not Responding" issue.
    const titleId = basename(filePath, extname(filePath))
    const emuDir = dirname(emulatorExe)
    const ebootPath = join(emuDir, 'user', 'games', titleId, 'eboot.bin')
    if (!existsSync(ebootPath)) {
      throw new Error(`PS4 game ${titleId} is not installed in shadPS4. Expected eboot at ${ebootPath}.`)
    }
    // Pre-launch cleanup: shadPS4 v0.16 keeps writing a pipeline cache archive
    // at user/cache/<TitleID>.zip even with pipelineCacheEnable = false, and
    // then crashes on the next launch with a "read-only archive" assertion
    // when it tries to update it. Delete the stale zip so the next launch
    // starts clean.
    try { rmSync(join(emuDir, 'user', 'cache', `${titleId}.zip`), { force: true }) } catch { /* ignore */ }
    // Skip the start-wrapper spawnDetached because shadPS4 is a console app and
    // `start ""` would create a visible terminal window that persists for the
    // entire gameplay session. windowsHide suppresses that console; the game
    // window (Vulkan-backed, separate from stdout) renders normally.
    // `-f true` forces fullscreen — the config.toml FullscreenMode value isn't
    // reliably respected in v0.16 but the CLI flag is.
    const child = spawn(emulatorExe, ['-g', ebootPath, '-f', 'true'], {
      cwd: emuDir,
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    })
    child.unref()
    startPlaytimeSession(filePath, basename(emulatorExe))
    return
  }

  // Dolphin on Mac needs its user folder on the drive so saves don't land on the
  // host. The folder holds a Mac-specific Config/ and symlinks Wii/ and GC/ into
  // the Windows user dir so NAND and memcards stay shared across OSes.
  // Note: Wii emulation on Apple Silicon currently crashes partway into boot
  // for the games we have (two Dolphin stables tested); the flag still points
  // the user dir at the drive so saves route correctly once that's fixed.
  if ((platform === 'wii' || platform === 'gamecube') && process.platform === 'darwin') {
    const userDir = join(driveRoot, 'emulators', 'dolphin', 'mac-userdir')
    spawnDetached(emulatorExe, ['-u', userDir, filePath])
    startPlaytimeSession(filePath, basename(emulatorExe))
    return
  }

  spawnDetached(emulatorExe, [filePath], padEnv)
  startPlaytimeSession(filePath, basename(emulatorExe))
}
