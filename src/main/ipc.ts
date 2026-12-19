import { app, ipcMain, BrowserWindow, shell, protocol, session, net } from 'electron'
import { readFileSync, existsSync, statSync, readdirSync, writeFileSync, mkdirSync, appendFileSync, unlinkSync } from 'fs'
import { promises as fsp } from 'fs'
import type { Cookie } from 'electron'
import { extname, dirname, join, basename, resolve, relative, isAbsolute } from 'path'
import { spawn, spawnSync } from 'child_process'
import { cpus, totalmem, tmpdir } from 'os'
import { createHash } from 'crypto'
import AdmZip from 'adm-zip'

const AUDIO_EXTS = new Set(['.mp3', '.flac', '.m4a', '.aac', '.ogg', '.wav', '.opus', '.wma'])

/**
 * The audio files in a music playlist folder, unordered. Skips the `._name.mp3`
 * stubs macOS leaves beside each file on a drive that has been to a Mac.
 */
function listAudioFiles(dir: string): string[] {
  return readdirSync(dir).filter((f) => !f.startsWith('._') && AUDIO_EXTS.has(extname(f).toLowerCase()))
}

// In-memory CBZ state — populated by manga:openCbz, served by the cbz:// protocol.
//
// Keyed by a token derived from the file path and mtime rather than a single
// global, for two reasons. The old scheme addressed pages as cbz://p/<index>,
// so page 0 of every volume shared one URL; that forced Cache-Control: no-store,
// because caching would have served the wrong page. Scrolling back through a
// volume then re-decompressed every page it passed. A token makes each URL
// identify one page of one volume, so responses can be cached, and reopening a
// volume reuses whatever Chromium still holds.
const IMAGE_RE = /\.(jpe?g|png|webp|gif|bmp)$/i

interface OpenCbz {
  entries: AdmZip.IZipEntry[]
  /** Decompressed pages, most-recently-used last. Bounded by bytes. */
  pageCache: Map<number, Buffer>
  pageCacheBytes: number
}

// One volume at a time. adm-zip reads the ENTIRE archive into memory
// (adm-zip.js:60 readFileSync), so an open volume costs its full file size:
// measured at +885 MB for Berserk Volume 38 alone, and 1.6 GB for two. Holding
// a second archive to save ~1s of re-indexing is not a trade worth making.
const MAX_OPEN_CBZ = 1
// A single Berserk volume is ~889 MB decompressed, so caching whole volumes is
// out of the question. This holds a working set around the reader's position.
const CBZ_PAGE_CACHE_BYTES = 96 * 1024 * 1024

const openCbzFiles = new Map<string, OpenCbz>()
import { getConfig, setConfig, getItems, getItem, getExtras, clearStoredDirTimes, getTechInfo, getDurationsForCategory, setLastOpened, setWatched, getFinishedGames, setGameFinished, setGenre, getStats, getDbPath, rerootPaths, getFavourites, setFavourite, probeDrive, getAllPosterPaths, getEpisodePaths, getBookmarks, addBookmark, removeBookmark, getBookSettings, setBookSettings, getWatchlist, setWatching, markWatchChecked, getSeriesMeta, setSeriesMeta } from './database'
import { watchKey } from './watchlistKey'
import { gameKey } from './gameKey'
import { lookupSeries } from './mangaUpdates'
import { getEpubInfo, readEpubChapter } from './epubReader'
import { scanLibrary, findPoster, findNamedPoster } from './scanner'
import { openVideo, openAudio, launchGame, getToolPath, openWithSystem, getEmulatorPath, emulatorNameFor } from './launcher'
import { registerPadAddonIpc } from './padAddonHost'
import { playtimeEvents } from './playtime'
import { readGameRequirements } from './gameRequirements'
import { getHomeData } from './home'
import { readWatchOrder, resolveSeriesDir } from './watchOrder'
import { checkPlaylistName, nextTrackNumber, playlistIndexField } from '../renderer/src/utils/playlistTarget'
import { applyTrackOrder, checkTrackOrder, isCustomOrder } from '../renderer/src/utils/trackOrder'
import { readAlbumJson, updateAlbumJson } from './albumJson'
import { clearProgress, progressFileFor, progressKey, readProgress, saveProgress, watchProgress, writeQueue, type VideoProgress } from './playbackProgress'
import { artworkStats, episodesWithoutStill, fillEpisodeStills, moveLegacyThumbnails, pruneArtwork, warmThumbs } from './thumbnails'
import { setCacheRootResolver } from './cacheDb'
import { setFfmpegResolver } from './episodeFrames'
import { findDriveByLabel, findDriveByLabelAsync, hideSystemPaths, runAdditiveSync, getDriveStats, isRsyncAvailable } from './sync'
import { runTransfer, checkConflicts, type TransferRequest, type Side as TransferSide } from './storageTransfer'
import { getBindings, setBindings, resetBindings, type ControllerBinding } from './controllerBindings'
import { getKeyboardBindings, setKeyboardBindings, resetKeyboardBindings, type KeyboardBinding } from './keyboardBindings'

const YT_SUFFIX_RE = /\s*[\[(](audio|official\s*audio|official\s*video|official\s*music\s*video|music\s*video|lyric\s*video?|lyrics|official|hd|hq)[\])]$/i

/** Async, non-blocking ffprobe — reads duration + ID3 tags from a file. */
function probeAudioMeta(filePath: string, ffprobePath: string): Promise<{ duration: number; title?: string; artist?: string }> {
  return new Promise((resolve) => {
    const proc = spawn(ffprobePath, [
      '-v', 'quiet', '-print_format', 'json',
      '-show_entries', 'format_tags=title,artist:format=duration',
      filePath
    ], { windowsHide: true })
    let stdout = ''
    proc.stdout.on('data', (d: Buffer) => { stdout += d.toString() })
    proc.on('close', (code) => {
      if (code !== 0 || !stdout) { resolve({ duration: 0 }); return }
      try {
        const data = JSON.parse(stdout) as { format?: { duration?: string; tags?: { title?: string; artist?: string } } }
        resolve({
          duration: parseFloat(data.format?.duration ?? '0') || 0,
          title:  data.format?.tags?.title,
          artist: data.format?.tags?.artist
        })
      } catch { resolve({ duration: 0 }) }
    })
    proc.on('error', () => resolve({ duration: 0 }))
  })
}

/** Async, non-blocking ffprobe — reads only the duration from a file's format metadata. */

/** Cached drive root — findDriveByLabel runs execSync in a loop, so we only do it once per session. */
let cachedLibraryRoot: string | null = null

/**
 * Resolve the Vault drive's current mount point.
 *
 * The volume label is the primary signal, but `findDriveByLabel` shells out to
 * `vol` for all 26 drive letters and comes back null whenever a just-plugged
 * USB volume is still enumerating. Every caller treated null as "no drive", so
 * a slow enumeration silently skipped the startup reroot and left all 10k
 * stored paths — and every poster_path — pointing at the other OS's mount
 * point, which is what a coverless library after a Mac→PC swap actually is.
 *
 * probeDrive() finds the same drive by its `.vault` marker (on Windows by
 * walking up from the running exe, which lives on the drive) and doesn't
 * depend on shelling out at all, so it's the fallback. Label first, though:
 * the cold-storage backup is a byte-for-byte copy and carries a `.vault`
 * marker of its own, so on a Mac with both volumes mounted the marker alone
 * could resolve to the backup.
 */
function resolveVaultRoot(): string | null {
  const label = getConfig('libraryLabel')
  const byLabel = label ? findDriveByLabel(label) : null
  if (byLabel) return byLabel
  // probeDrive() reports cwd in a dev build (there is no drive), so only trust
  // it when packaged — otherwise a dev run would "resolve" the repo directory
  // as the library root.
  if (!app.isPackaged) return null
  const probe = probeDrive()
  return probe.ok ? probe.root : null
}

/**
 * Bring stored absolute paths in line with where the drive is mounted *now*,
 * then remember that root. Called once at startup, before any window exists,
 * so the first render already reads correct paths — the reroot used to happen
 * inside the `library:getConfig` handler, which meant it was skipped entirely
 * whenever the label lookup came up empty, and the library rendered against
 * the previous machine's paths until the user happened to run a scan.
 */
export function reconcileDriveRoot(): void {
  // Never auto-reroot the dev DB at startup. A dev run against a plugged-in
  // drive would otherwise rewrite ./dev-data's paths on launch.
  if (!app.isPackaged) return
  const root = resolveVaultRoot()
  if (!root) return
  const storedRoot = getConfig('driveRoot')
  if (storedRoot && storedRoot !== root) rerootPaths(storedRoot, root)
  setConfig('driveRoot', root)
}

/**
 * Append a timestamped line to <driveRoot>/app/logs/yt-dlp.log so YouTube download
 * failures are inspectable in a packaged build (console output goes nowhere there).
 */
function logYtDlp(driveRoot: string, scope: string, message: string): void {
  try {
    const logDir = join(driveRoot, 'app', 'logs')
    if (!existsSync(logDir)) mkdirSync(logDir, { recursive: true })
    const line = `[${new Date().toISOString()}] [${scope}] ${message}\n`
    appendFileSync(join(logDir, 'yt-dlp.log'), line, 'utf-8')
  } catch {
    /* logging is best-effort — never break a download because the log file is unwritable */
  }
}

// ─── Typed titles in yt-dlp output templates ─────────────────────────────────

const FULLWIDTH_FOR: Record<string, string> = { '/': '⧸', '\\': '⧹' }

/**
 * Text the user typed, made safe to place literally in a yt-dlp -o template.
 *
 * Characters Windows forbids in file names become the full-width look-alikes
 * yt-dlp itself uses for titles it fetches ("：" "？" "｜" "⧸"), which is how the
 * rest of the library is named. Left as they were, yt-dlp's last-resort path
 * sanitiser turned each into "#": "September 7th at 15:33" was saved as
 * "15#33". "%" is doubled because the template reads it as a field marker,
 * and trailing dots and spaces go because Windows drops them from names.
 */
export function templateSafe(text: string): string {
  return text
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/[/\\:*?"<>|]/g, (c) => FULLWIDTH_FOR[c] ?? String.fromCharCode(c.charCodeAt(0) + 0xfee0))
    .replace(/[\s.]+$/, '')
    .replace(/%/g, '%%')
}

// ─── YouTube playlist covers ─────────────────────────────────────────────────

/**
 * Cover art for every YouTube playlist, keyed by playlist name.
 *
 * A playlist is only a folder under media/youtube — the scanner records the
 * folder name on each video's genre, and there is no playlist row to hang a
 * cover on. So the folder carries its own, as poster.jpg or similar, and this
 * reads it straight off disk. null means no cover file; the renderer then
 * falls back to the playlist's first video.
 */
function listPlaylistCovers(root: string): Record<string, string | null> {
  const youtubeDir = join(root, 'media', 'youtube')
  const covers: Record<string, string | null> = {}
  if (!existsSync(youtubeDir)) return covers
  try {
    for (const entry of readdirSync(youtubeDir, { withFileTypes: true })) {
      if (entry.isDirectory()) covers[entry.name] = findNamedPoster(join(youtubeDir, entry.name))
    }
  } catch {
    /* an unreadable folder costs covers, not the page — videos still show */
  }
  return covers
}

// ─── YouTube cookies (for age-gated / bot-checked videos) ────────────────────

function getCookiesPath(driveRoot: string): string {
  return join(driveRoot, 'app', 'yt-cookies.txt')
}

// Cookies whose presence + expiration genuinely gate YouTube auth. Used to pick
// which expiration is meaningful — LOGIN_INFO often shows decades-out timestamps,
// the SID-family cookies are the real authority on session lifetime.
const AUTH_COOKIE_NAMES = new Set([
  'SID', 'HSID', 'SSID', 'APISID', 'SAPISID',
  '__Secure-1PSID', '__Secure-3PSID',
  '__Secure-1PAPISID', '__Secure-3PAPISID',
  'LOGIN_INFO'
])

interface CookieStatus {
  exists: boolean
  path: string
  expiresAt: number | null    // unix seconds — earliest auth cookie expiry
  daysRemaining: number | null
  refreshedAt: number | null  // unix seconds — file mtime
}

function readCookieStatus(driveRoot: string): CookieStatus {
  const path = getCookiesPath(driveRoot)
  if (!existsSync(path)) {
    return { exists: false, path, expiresAt: null, daysRemaining: null, refreshedAt: null }
  }
  const refreshedAt = Math.floor(statSync(path).mtimeMs / 1000)
  let earliest: number | null = null
  try {
    const lines = readFileSync(path, 'utf-8').split('\n')
    for (const raw of lines) {
      const line = raw.trim()
      if (!line || line.startsWith('#')) continue
      const fields = line.split('\t')
      if (fields.length < 7) continue
      const [, , , , expirationStr, name] = fields
      const expiration = parseInt(expirationStr, 10)
      if (!Number.isFinite(expiration) || expiration <= 0) continue
      if (!AUTH_COOKIE_NAMES.has(name)) continue
      if (earliest === null || expiration < earliest) earliest = expiration
    }
  } catch {
    /* corrupt cookies file — treat as no expiration data */
  }
  const daysRemaining = earliest === null
    ? null
    : Math.floor((earliest - Date.now() / 1000) / 86400)
  return { exists: true, path, expiresAt: earliest, daysRemaining, refreshedAt }
}

function writeCookiesFile(driveRoot: string, cookies: Cookie[]): void {
  const path = getCookiesPath(driveRoot)
  const dir = dirname(path)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })

  // Netscape cookies.txt format. yt-dlp reads this format directly.
  // Fields: domain \t includeSubdomains \t path \t secure \t expiration \t name \t value
  const header = [
    '# Netscape HTTP Cookie File',
    '# Generated by Vault — refresh from Settings → YouTube Cookies',
    ''
  ].join('\n')

  const lines = cookies.map((c) => {
    // hostOnly=true means "exact host match" — Netscape encodes this as no leading dot
    // and includeSubdomains=FALSE. Otherwise we add a leading dot if missing.
    const includeSubdomains = !c.hostOnly
    let domain = c.domain ?? ''
    if (includeSubdomains && !domain.startsWith('.')) domain = '.' + domain
    if (!includeSubdomains && domain.startsWith('.')) domain = domain.slice(1)
    const expiration = c.expirationDate ? Math.floor(c.expirationDate) : 0
    return [
      domain,
      includeSubdomains ? 'TRUE' : 'FALSE',
      c.path ?? '/',
      c.secure ? 'TRUE' : 'FALSE',
      expiration.toString(),
      c.name,
      c.value
    ].join('\t')
  })

  // Windows refuses to recreate a +h file: writeFileSync throws EPERM. That is
  // how every cookie refresh since the file was first hidden failed silently —
  // the error was caught and logged, the stale file kept, and the UI reported
  // the old refresh date straight back at the user. Unlinking first avoids it
  // (unlink works on hidden files).
  if (existsSync(path)) {
    try { unlinkSync(path) } catch { /* fall through — the write may still succeed */ }
  }
  writeFileSync(path, header + lines.join('\n') + '\n', 'utf-8')
  // Restore the attribute so app/ internals stay hidden like the rest of the drive.
  if (process.platform === 'win32') {
    try { spawnSync('attrib', ['+h', path], { shell: true }) } catch { /* cosmetic only */ }
  }
}

/** Classify a yt-dlp stderr blob into a user-friendly error kind. */
function classifyYtDlpError(stderr: string): 'age-restricted' | 'bot-check' | 'unavailable' | 'other' {
  const s = stderr.toLowerCase()
  if (s.includes('confirm your age') || s.includes('age-restricted')) return 'age-restricted'
  if (s.includes("confirm you're not a bot") || s.includes('confirm you are not a bot')) return 'bot-check'
  if (s.includes('video unavailable') || s.includes('private video') || s.includes('removed')) return 'unavailable'
  return 'other'
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Distinct from any real yt-dlp exit code, so a spawn failure is never mistaken for one. */
const SPAWN_FAILED = -999

// Music download retry/pacing. YouTube's media endpoint intermittently rejects
// requests that carry no PO Token — measured 2026-08-17 at roughly a 50%
// per-attempt success rate on the same track with identical arguments. Each
// fresh extraction lands on a different edge server, so re-spawning yt-dlp is
// what re-rolls the outcome; retrying the HTTP fetch alone would re-hit the same
// rejecting URL. Separately, a back-to-back batch of 3 went 0/3 while spaced
// single downloads went 7/12, so consecutive tracks are given breathing room.
const MUSIC_MAX_ATTEMPTS = 3
const MUSIC_RETRY_BACKOFF_MS = [3000, 8000]
const MUSIC_TRACK_GAP_MS = 3000

/**
 * Is this yt-dlp stderr worth another attempt? Deliberately narrow — only the
 * transient failures a fresh extraction can clear, chiefly the bare 403 on the
 * media endpoint that PO Token enforcement produces. Permanent conditions are
 * excluded first so no amount of retrying is wasted on them.
 *
 * Kept separate from classifyYtDlpError on purpose: adding a kind there would
 * widen the shared DownloadProgress.errorKind union and change what the video
 * page renders. This predicate is music-only and touches nothing else.
 */
function isRetryableYtDlpError(stderr: string): boolean {
  // Weigh only fatal ERROR lines. yt-dlp's WARNING output routinely mentions
  // "HTTP Error 403" while explaining why it skipped a client (the mweb GVS
  // PO Token notice does exactly that), so matching the whole blob would retry
  // runs that actually failed for a permanent reason.
  const s = stderr
    .split(/\r?\n/)
    .filter((l) => l.trim().toLowerCase().startsWith('error:'))
    .join('\n')
    .toLowerCase()
  if (!s) return false
  if (s.includes('video unavailable') || s.includes('private video') ||
      s.includes('members-only') || s.includes('removed')) return false
  return s.includes('http error 403') ||
         s.includes('http error 429') ||
         s.includes('unable to download video data') ||
         s.includes('read timed out') ||
         s.includes('connection reset') ||
         s.includes('temporary failure')
}

export function registerIpcHandlers(win: BrowserWindow): void {
  // ─── Window controls ──────────────────────────────────────────────────────
  ipcMain.handle('window:minimize', () => win.minimize())
  ipcMain.handle('window:maximize', () => {
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  ipcMain.handle('window:close', () => win.close())

  // ─── Library config ───────────────────────────────────────────────────────
  // Returns the saved label AND resolves it to a path (or null if drive not found)
  ipcMain.handle('library:getConfig', () => {
    const label = getConfig('libraryLabel')
    const resolvedPath = resolveVaultRoot()
    // Backstop for reconcileDriveRoot(), which already ran at startup. Still
    // worth repeating here: this handler re-runs after library:setLabel, and a
    // drive that lost a letter race at boot can resolve by the time the
    // renderer asks.
    if (resolvedPath) {
      const storedRoot = getConfig('driveRoot')
      if (storedRoot && storedRoot !== resolvedPath) rerootPaths(storedRoot, resolvedPath)
      setConfig('driveRoot', resolvedPath)
    }
    return { label, resolvedPath }
  })

  ipcMain.handle('library:setLabel', (_event, label: string) => {
    setConfig('libraryLabel', label)
    cachedLibraryRoot = null  // invalidate so next call re-resolves the new drive
  })

  ipcMain.handle('library:findDrive', (_event, label: string) => findDriveByLabelAsync(label))

  // ─── Library scan ─────────────────────────────────────────────────────────
  function resolveRootForScan(label: string): string {
    const root = resolveVaultRoot()
    if (!root) throw new Error(`Library drive "${label}" not found. Is it plugged in?`)
    const storedRoot = getConfig('driveRoot')
    if (storedRoot && storedRoot !== root) rerootPaths(storedRoot, root)
    setConfig('driveRoot', root)
    return root
  }

  // After a scan, generate any missing thumbnails in the background so the first
  // visit to a shelf paints from cache rather than resizing as the user scrolls.
  // Deliberately not awaited: the scan result should return immediately, and
  // warmThumbs yields between images so this cannot stall the UI.
  function warmThumbsInBackground(root: string): void {
    const items = getAllPosterPaths()
    // Playlist covers live in their playlist folder rather than the database,
    // so they are added explicitly. Left out of the keep set, every scan would
    // prune them and the next visit would resize them all over again.
    const coverPaths = Object.values(listPlaylistCovers(root)).filter((p): p is string => p !== null)
    // Episode stills are cached under the video path; keep those too.
    const pruned = pruneArtwork([...items.map((i) => i.path), ...coverPaths, ...getEpisodePaths()])
    // Warm at the width each surface actually requests, or the first visit
    // would regenerate anyway. Music art is displayed on a minmax(360px) grid
    // and YouTube on minmax(260px), against 155px shelf cards.
    const widthFor = (category: string): number =>
      category === 'music' ? 720 : category === 'youtube' ? 520 : 310
    const byWidth = new Map<number, string[]>()
    for (const i of items) {
      const w = widthFor(i.category)
      const list = byWidth.get(w)
      if (list) list.push(i.path)
      else byWidth.set(w, [i.path])
    }
    // Covers show at 720 on both the playlist card and the detail hero, so
    // that one width is the one worth warming.
    if (coverPaths.length) {
      const list = byWidth.get(720)
      if (list) list.push(...coverPaths)
      else byWidth.set(720, [...coverPaths])
    }
    void Promise.all([...byWidth].map(([w, paths]) => warmThumbs(paths, undefined, w)))
      .then((results) => results.reduce(
        (a, b) => ({ created: a.created + b.created, cached: a.cached + b.cached, failed: a.failed + b.failed }),
        { created: 0, cached: 0, failed: 0 }
      ))
      .then(({ created, cached, failed }) => {
        const { count, bytes } = artworkStats()
        console.log(
          `[vault] thumbnails: ${created} created, ${cached} already cached, ${failed} failed` +
            `${pruned ? `, ${pruned} pruned` : ''} — cache now ${count} items, ` +
            `${(bytes / 1048576).toFixed(1)} MB`
        )
      })
      .catch((e) => console.error('[vault] thumbnail warm failed:', e))
  }

  ipcMain.handle('library:scan', () => {
    const label = getConfig('libraryLabel')
    if (!label) throw new Error('Library drive label is not configured.')
    const root = resolveRootForScan(label)
    hideSystemPaths(root)
    clearImageCache()
    const { updated } = scanLibrary(root, getToolPath(root, 'ffprobe'), true)
    warmThumbsInBackground(root)
    startStillFill()
    return { count: updated }
  })

  ipcMain.handle('library:forceScan', () => {
    const label = getConfig('libraryLabel')
    if (!label) throw new Error('Library drive label is not configured.')
    const root = resolveRootForScan(label)
    hideSystemPaths(root)
    clearImageCache()
    // Only the dir-mtime cache is cleared. The per-file mtimes stay — they are
    // migrateRenamedPaths' match key, and the `force` flag below is what makes
    // this a full re-upsert.
    clearStoredDirTimes()
    const { total } = scanLibrary(root, getToolPath(root, 'ffprobe'), false, true)
    warmThumbsInBackground(root)
    startStillFill()
    return { count: total }
  })

  // ─── Library queries ──────────────────────────────────────────────────────
  ipcMain.handle('library:getAlbumTracks', async (_event, firstTrackPath: string) => {
    const dir = dirname(firstTrackPath)
    if (!existsSync(dir)) return []

    // Metadata cache — stored inside album.json under a "durations" key
    // Format evolved from Record<string, number> → Record<string, { duration, title?, artist?, probed? }>
    const albumData = readAlbumJson(dir)

    // Play order: a saved drag order if there is one, else file-name order.
    const audioFiles = applyTrackOrder(listAudioFiles(dir), albumData.order)

    // Find album art to attach to each track (enables per-track cover in multi-album shuffle)
    const artPath = findPoster(dir)

    const rawCache = (albumData.durations ?? {}) as Record<string, number | { duration: number; title?: string; artist?: string; probed?: boolean }>
    type TrackMeta = { duration: number; title?: string; artist?: string; probed?: boolean }
    const cache: Record<string, TrackMeta> = {}
    for (const [k, v] of Object.entries(rawCache)) {
      cache[k] = typeof v === 'number' ? { duration: v } : v
    }

    // Resolve ffprobe path once if any tracks need probing
    const needsProbe = audioFiles.some((f) => !cache[f]?.probed)
    const ffprobePath = needsProbe ? getToolPath(resolveLibraryRoot(), 'ffprobe') : ''

    // Probe all uncached tracks in parallel
    const entries = await Promise.all(audioFiles.map(async (f) => {
      let entry = cache[f]
      if (!entry?.probed) {
        const meta = await probeAudioMeta(join(dir, f), ffprobePath)
        entry = { ...meta, probed: true }
        cache[f] = entry
      }
      return { f, entry }
    }))

    const cacheUpdated = needsProbe

    const tracks = entries.map(({ f, entry }) => {
      const fullPath = join(dir, f)
      const base = basename(f, extname(f))
      const trackMatch = base.match(/^(\d+)[.\s\-]+(.+)$/)
      const trackNumber = trackMatch ? parseInt(trackMatch[1], 10) : 0

      // Parse filename — convention: "NN - Title - Artist.mp3"
      const rawFilename = trackMatch ? trackMatch[2].trim() : base
      const stripped = rawFilename.replace(/^\d+[\.\s]+/, '').trim() || rawFilename
      const firstDash = stripped.indexOf(' - ')
      const fileTitle  = firstDash >= 0 ? stripped.slice(0, firstDash).trim() : stripped
      const fileArtist = firstDash >= 0 ? stripped.slice(firstDash + 3).trim() || undefined : undefined

      const idTitle  = entry.title  ? entry.title.replace(YT_SUFFIX_RE, '').trim()  : ''
      const idArtist = entry.artist ? entry.artist.replace(YT_SUFFIX_RE, '').trim() : ''

      // Some YouTube Music playlists embed the track title as the ID3 artist and the album
      // name as the ID3 title — detectable when the artist field starts with an ordinal like "1. "
      const metaInverted = !!idArtist && /^\d+[\.\s]/.test(idArtist)

      let title: string
      let artist: string | undefined
      if (metaInverted) {
        title  = fileTitle
        artist = fileArtist
      } else if (idTitle) {
        title  = idTitle
        artist = idArtist || undefined
      } else {
        title  = fileTitle
        artist = fileArtist
      }

      return { path: fullPath, trackNumber, title, artist, duration: entry.duration, artPath }
    })

    if (cacheUpdated) {
      // Merged into a fresh read: the probes above were awaited, and a drag may
      // have saved a new order (or the scan new metadata) in the meantime.
      try {
        updateAlbumJson(dir, (d) => ({
          ...d,
          durations: { ...((d.durations ?? {}) as Record<string, unknown>), ...cache }
        }))
      } catch { /* non-fatal: the cache is rebuilt next time */ }
    }

    return tracks
  })

  // ─── Playlist track order ─────────────────────────────────────────────────
  // A playlist's folder from its first track's path, refusing anything that is
  // not a folder directly inside media/music (the renderer only ever sends a
  // path it was given, but this is what decides where album.json is written).
  function musicPlaylistFolder(firstTrackPath: string): string {
    const musicDir = resolve(resolveLibraryRoot(), 'media', 'music')
    const dir = resolve(dirname(String(firstTrackPath)))
    const rel = relative(musicDir, dir)
    if (!rel || rel === '..' || isAbsolute(rel) || /[\\/]/.test(rel) || !existsSync(dir)) {
      throw new Error('Not a music playlist folder.')
    }
    return dir
  }

  /** Whether the playlist has a saved order that differs from file-name order. */
  ipcMain.handle('library:hasCustomTrackOrder', (_event, firstTrackPath: string): boolean => {
    const dir = musicPlaylistFolder(firstTrackPath)
    return isCustomOrder(listAudioFiles(dir), readAlbumJson(dir).order)
  })

  /**
   * Saves a playlist's track order (file names, first to last), or with null
   * clears it so the playlist goes back to file-name order. Returns the order
   * now in effect, which also places any track added since the page loaded.
   */
  ipcMain.handle('library:setTrackOrder', (_event, firstTrackPath: string, names: string[] | null): { order: string[]; custom: boolean } => {
    const dir = musicPlaylistFolder(firstTrackPath)
    const files = listAudioFiles(dir)
    let saved: string[] | undefined
    if (names !== null) {
      const check = checkTrackOrder(names, files)
      if (!check.ok) throw new Error(check.error)
      saved = check.order
    }
    const data = updateAlbumJson(dir, (d) => {
      const { order: _old, ...rest } = d
      return saved && isCustomOrder(files, saved) ? { ...rest, order: saved } : rest
    })
    return { order: applyTrackOrder(files, data.order), custom: isCustomOrder(files, data.order) }
  })

  ipcMain.handle('library:getStats',        () => getStats())
  ipcMain.handle('library:getHome',         () => { ensureProgressWatch(); return getHomeData(resolveLibraryRoot()) })
  ipcMain.handle('library:getItems',        (_event, category: string) => {
    const items = getItems(category)
    if (category !== 'games') return items
    const root = resolveLibraryRoot()
    const finished = getFinishedGames()
    return (items as { filePath: string }[]).map((i) => {
      const key = gameKey(root, i.filePath)
      return key !== null && finished.has(key) ? { ...i, finished: true, finishedAt: finished.get(key) } : i
    })
  })
  ipcMain.handle('library:getItem',         (_event, id: number) => getItem(id))
  ipcMain.handle('library:getExtras',       (_event, seriesTitle: string, parentCategory?: string) => getExtras(seriesTitle, parentCategory))
  ipcMain.handle('library:getTechInfo',     (_event, filePath: string) => getTechInfo(filePath))
  ipcMain.handle('library:getDurations',    (_event, category: string) => getDurationsForCategory(category))
  ipcMain.handle('library:getEpubInfo',     (_event, filePath: string) => getEpubInfo(filePath))
  ipcMain.handle('library:readEpubChapter', (_event, filePath: string, chapterHref: string) => readEpubChapter(filePath, chapterHref))

  // ─── Last opened tracking ─────────────────────────────────────────────────
  ipcMain.handle('library:markOpened', (_event, filePath: string) => setLastOpened(filePath))
  ipcMain.handle('library:setWatched', (_event, filePath: string, watched: boolean) => setWatched(filePath, watched))

  // Returns how the game stands now, for the page to show without a reload.
  ipcMain.handle('library:setGameFinished', (_event, filePath: string, on: boolean) => {
    const key = gameKey(resolveLibraryRoot(), filePath)
    if (key === null) return { finished: false, finishedAt: null }
    setGameFinished(key, filePath, on === true)
    const now = getFinishedGames()
    return { finished: now.has(key), finishedAt: now.get(key) ?? null }
  })

  // ─── Genre editing (movies) ───────────────────────────────────────────────
  ipcMain.handle('library:setGenre', (_event, filePath: string, genre: string | null) => {
    setGenre(filePath, genre)
    // Persist to sidecar movie.json so genres survive a full rescan
    try {
      const movieDir = dirname(filePath)
      const sidecarPath = join(movieDir, 'movie.json')
      let sidecar: Record<string, unknown> = {}
      if (existsSync(sidecarPath)) {
        try { sidecar = JSON.parse(readFileSync(sidecarPath, 'utf-8')) } catch { /* corrupt — overwrite */ }
      }
      if (genre && genre.trim().length > 0) {
        sidecar.genre = genre.split(',').map((g) => g.trim()).filter(Boolean)
      } else {
        delete sidecar.genre
      }
      writeFileSync(sidecarPath, JSON.stringify(sidecar, null, 2), 'utf-8')
    } catch (err) {
      console.warn('[library:setGenre] sidecar write failed:', err)
    }
  })

  // ─── Favourites ───────────────────────────────────────────────────────────
  ipcMain.handle('playlist:getFavourites', () => getFavourites())
  ipcMain.handle('playlist:setFavourite', (_event, albumPath: string, isFav: boolean) => setFavourite(albumPath, isFav))

  // ─── Watch order ──────────────────────────────────────────────────────────

  ipcMain.handle('library:getWatchOrder', (_event, seriesTitle: string, category: string) =>
    readWatchOrder(resolveLibraryRoot(), seriesTitle, category))

  ipcMain.handle('library:getWatchGuide', (_event, seriesTitle: string, category: string) => {
    const seriesDir = resolveSeriesDir(resolveLibraryRoot(), seriesTitle, category)
    if (!seriesDir) return null
    const filePath = join(seriesDir, 'watchguide.txt')
    if (!existsSync(filePath)) return null
    return readFileSync(filePath, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
  })

  // ─── Image loading ────────────────────────────────────────────────────────
  // Serves single images to the renderer as data URIs: album art for the player
  // bar and the album detail page. Shelf posters do NOT come through here — they
  // load straight from disk over media:// (see PosterImage.tsx), because holding
  // 240 base64 strings alive cost ~125 MB of JS heap and the GC pauses that came
  // with it froze scrolling.
  //
  // Still async rather than readFileSync: the main process is single-threaded,
  // and a blocking read stalls every other IPC behind it. On a USB drive that
  // has spun down that is seconds, not milliseconds.
  //
  // Bounded by BYTES rather than entry count, since art ranges from a few KB to
  // several MB and a fixed count would let large files dominate. Insertion order
  // gives LRU-ish eviction; re-reading after eviction costs one async read.
  const IMAGE_CACHE_MAX_BYTES = 16 * 1024 * 1024
  const imageCache = new Map<string, string>()
  let imageCacheBytes = 0

  ipcMain.handle('library:readImage', async (_event, filePath: string) => {
    if (!filePath) return null

    const hit = imageCache.get(filePath)
    if (hit !== undefined) {
      // Refresh recency: delete + re-set moves this key to the end of the
      // insertion order, so the eviction loop below reaches it last.
      imageCache.delete(filePath)
      imageCache.set(filePath, hit)
      return hit
    }

    const ext = extname(filePath).toLowerCase().replace('.', '')
    const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg'

    let buf: Buffer
    try {
      buf = await fsp.readFile(filePath)
    } catch {
      // Missing, unreadable, or the drive went away mid-scroll. Returning null
      // lets the renderer fall back to its placeholder instead of throwing.
      return null
    }

    const uri = `data:${mime};base64,${buf.toString('base64')}`

    // Never cache a single poster large enough to evict everything else.
    if (uri.length < IMAGE_CACHE_MAX_BYTES / 4) {
      imageCache.set(filePath, uri)
      imageCacheBytes += uri.length
      while (imageCacheBytes > IMAGE_CACHE_MAX_BYTES && imageCache.size > 1) {
        const oldest = imageCache.keys().next().value as string
        imageCacheBytes -= imageCache.get(oldest)!.length
        imageCache.delete(oldest)
      }
    }
    return uri
  })

  // A rescan can replace artwork underneath us; drop the cache so the next
  // request re-reads from disk rather than serving a stale image.
  function clearImageCache(): void {
    imageCache.clear()
    imageCacheBytes = 0
  }

  // ─── Playback ─────────────────────────────────────────────────────────────
  function resolveLibraryRoot(): string {
    if (!cachedLibraryRoot) {
      const resolved = resolveVaultRoot()
      // Only cache a real answer. Caching the cwd fallback would pin every
      // emulator and mpv path for the rest of the session to a wrong root
      // because of one unlucky lookup during drive enumeration.
      if (!resolved) {
        console.error('[vault] Library drive not found — falling back to cwd. Playback may fail.')
        return process.cwd()
      }
      cachedLibraryRoot = resolved
    }
    return cachedLibraryRoot
  }

  // Episode stills are grabbed with the ffmpeg bundled beside mpv.
  setFfmpegResolver(() => getToolPath(resolveLibraryRoot(), 'ffmpeg'))

  // The artwork cache keys entries by path within the library, so it needs the
  // root — but only a real one. resolveLibraryRoot falls back to the working
  // directory when the drive is missing, and it caches only a real answer.
  setCacheRootResolver(() => {
    resolveLibraryRoot()
    return cachedLibraryRoot
  })

  // One-time move of artwork out of library.db into cache.db. Runs here, before
  // the window loads, so the first shelf reads from the new cache instead of
  // regenerating what is mid-move. The first launch that does it pauses for a
  // few seconds while library.db is compacted.
  try {
    const moved = moveLegacyThumbnails()
    if (moved) {
      console.log(
        `[vault] artwork moved to cache.db: ${moved.moved} entries (${moved.duplicates} duplicates dropped); ` +
          `library.db ${(moved.bytesBefore / 1048576).toFixed(1)} MB -> ${(moved.bytesAfter / 1048576).toFixed(1)} MB`
      )
    }
  } catch (e) {
    console.error('[vault] artwork move to cache.db failed; will retry next launch:', e)
  }

  // When a video was last launched or reported a position. Background still
  // grabbing waits while this is recent, so ffmpeg never competes with mpv
  // for the library drive; mpv reports every 5 seconds while playing.
  let lastVideoActivity = 0
  const videoRecentlyActive = (): boolean => Date.now() - lastVideoActivity < 30_000

  /** Fills in episode stills not grabbed yet; a no-op while a fill runs. */
  function startStillFill(): void {
    try {
      void fillEpisodeStills(episodesWithoutStill(getEpisodePaths()), videoRecentlyActive)
        .then((r) => {
          if (!r) return
          console.log(
            `[vault] episode stills: ${r.created} grabbed, ${r.failed} failed` +
              (r.stopped === 'no-ffmpeg' ? ' — skipped: ffmpeg not available' : '') +
              (r.stopped === 'files-missing' ? ' — stopped: episode files not found (drive gone?)' : '')
          )
        })
        .catch((e) => console.error('[vault] episode still fill failed:', e))
    } catch (e) {
      console.error('[vault] episode still fill could not start:', e)
    }
  }
  // After launch has settled, so it never slows startup.
  setTimeout(startStillFill, 30_000)

  ipcMain.handle('playback:openFile', async (_event, filePath: string) => {
    const err = await shell.openPath(filePath)
    if (err) console.error('[vault] shell.openPath failed:', err)
  })

  // Watches for mpv's position reports, folding them into the database as they
  // land. Started with the first video launched or the first page to show
  // positions, rather than at startup, so it only runs once there is a reason.
  let stopProgressWatch: (() => void) | null = null
  function ensureProgressWatch(): void {
    if (stopProgressWatch) return
    try {
      stopProgressWatch = watchProgress(
        () => {
          lastVideoActivity = Date.now()
          if (!win.isDestroyed()) win.webContents.send('playback:progressChanged')
        },
        () => { stopProgressWatch = null }
      )
    } catch {
      /* no watcher: reports are still folded in whenever a page reads positions */
    }
  }

  // `upNext`: the videos that follow this one (rest of a YouTube playlist,
  // following episodes), played on in the same window. Autoplay decides
  // whether mpv moves on by itself; the Next button works either way.
  ipcMain.handle('playback:openVideo', (_event, filePath: string, category?: string, startSeconds?: number,
    upNext?: { filePath: string; title: string; startSeconds?: number }[], title?: string) => {
    setLastOpened(filePath)
    lastVideoActivity = Date.now()
    const root = resolveLibraryRoot()
    ensureProgressWatch()
    const hwdec = getConfig('hwdec') ?? 'off'
    if (Array.isArray(upNext) && upNext.length > 0) {
      const autoplay = getConfig('autoplay') === 'on'
      const entries = [
        { filePath, title: title ?? '', startSeconds: startSeconds ?? 0 },
        ...upNext.map((e) => ({ filePath: e.filePath, title: e.title, startSeconds: e.startSeconds ?? 0 })),
      ]
      const q = writeQueue(root, entries, { autoplay, category })
      openVideo(filePath, root, hwdec, category, { queue: { ...q, autoplay } })
    } else {
      openVideo(filePath, root, hwdec, category, { startSeconds, progressFile: progressFileFor(root, filePath) })
    }
    win.webContents.send('music:pause')
  })

  ipcMain.handle('playback:getProgress', (_event, filePaths: string[]): Record<string, VideoProgress> => {
    ensureProgressWatch()
    return readProgress(resolveLibraryRoot(), filePaths)
  })

  ipcMain.handle('playback:clearProgress', (_event, filePath: string) => {
    clearProgress(resolveLibraryRoot(), filePath)
    if (!win.isDestroyed()) win.webContents.send('playback:progressChanged')
  })

  // Reading position from the app's own comic, manga and book readers.
  ipcMain.handle('reading:saveProgress', (_event, filePath: string, position: number, total: number, finished: boolean) => {
    if (!isFinite(position) || !isFinite(total) || position < 0 || total <= 0) return
    saveProgress(resolveLibraryRoot(), filePath, {
      position, duration: total, finished: finished === true, savedAt: Math.floor(Date.now() / 1000)
    })
  })

  // Book reader bookmarks and per-book settings, keyed like reading progress.
  ipcMain.handle('books:getBookmarks', (_event, filePath: string) =>
    getBookmarks(progressKey(resolveLibraryRoot(), filePath)))
  ipcMain.handle('books:addBookmark', (_event, filePath: string, b: { position: number; chapter: string; snippet: string }) => {
    if (!isFinite(b.position) || b.position < 0) return null
    return addBookmark(progressKey(resolveLibraryRoot(), filePath), {
      position: b.position, chapter: String(b.chapter).slice(0, 200), snippet: String(b.snippet).slice(0, 300),
    })
  })
  ipcMain.handle('books:removeBookmark', (_event, id: number) => removeBookmark(id))
  ipcMain.handle('books:getSettings', (_event, filePath: string) =>
    getBookSettings(progressKey(resolveLibraryRoot(), filePath)))
  ipcMain.handle('books:setSettings', (_event, filePath: string, json: string | null) =>
    setBookSettings(progressKey(resolveLibraryRoot(), filePath), json))

  // Manga/comics watchlist. The page speaks in series folder paths; keys stay here.
  ipcMain.handle('watchlist:get', (_event, folders: string[]) => {
    const root = resolveLibraryRoot()
    const rows = new Map(getWatchlist().map((r) => [r.seriesKey, r]))
    const out: Record<string, { addedAt: number; checkedAt: number | null }> = {}
    for (const folder of folders) {
      const key = watchKey(root, folder)
      const row = key ? rows.get(key) : undefined
      if (row) out[folder] = { addedAt: row.addedAt, checkedAt: row.checkedAt }
    }
    return out
  })
  ipcMain.handle('watchlist:set', (_event, folder: string, watching: boolean) => {
    const key = watchKey(resolveLibraryRoot(), folder)
    if (key) setWatching(key, watching === true)
  })
  ipcMain.handle('watchlist:checked', (_event, folder: string) => {
    const key = watchKey(resolveLibraryRoot(), folder)
    if (key) markWatchChecked(key)
  })
  // Release info from MangaUpdates, as last fetched, by folder.
  ipcMain.handle('watchlist:getMeta', (_event, folders: string[]) => {
    const root = resolveLibraryRoot()
    const out: Record<string, ReturnType<typeof getSeriesMeta>> = {}
    for (const folder of folders) {
      const key = watchKey(root, folder)
      const m = key ? getSeriesMeta(key) : null
      if (m) out[folder] = m
    }
    return out
  })
  // Looks one series up online now. The page calls it once per series, so it
  // can show progress and stop between them. A watched series counts as checked.
  ipcMain.handle('watchlist:checkOnline', async (_event, folder: string) => {
    const key = watchKey(resolveLibraryRoot(), folder)
    if (!key) return { ok: false, error: 'not in the library' }
    const name = folder.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''
    const fetchJson = async (url: string, init?: { method?: string; body?: string }): Promise<unknown> => {
      const resp = await net.fetch(url, {
        method: init?.method ?? 'GET', body: init?.body,
        headers: init?.body ? { 'Content-Type': 'application/json' } : undefined
      })
      if (!resp.ok) throw new Error(`MangaUpdates HTTP ${resp.status}`)
      return resp.json()
    }
    try {
      const meta = await lookupSeries(name, getSeriesMeta(key)?.muId ?? null, fetchJson)
      if (!meta) return { ok: false, error: 'no match on MangaUpdates' }
      setSeriesMeta(key, meta)
      markWatchChecked(key)
      return { ok: true, meta }
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
  })

  ipcMain.handle('settings:get', (_event, key: string, fallback: string) => getConfig(key) ?? fallback)
  ipcMain.handle('settings:set', (_event, key: string, value: string) => { setConfig(key, value) })
  ipcMain.on('settings:set-sync', (event, key: string, value: string) => { setConfig(key, value); event.returnValue = null })
  ipcMain.handle('playback:openAudio', (_event, filePath: string) => {
    openAudio(filePath, resolveLibraryRoot())
    win.webContents.send('music:pause')
  })
  // Recorded once the launch has gone through (it throws when the game can't
  // run here), so Home's "Recently played" is in the order games were played.
  // Videos and books record theirs as they open; games never did, which left
  // that row ordered by playtime instead.
  ipcMain.handle('playback:launchGame', async (_event, filePath: string, platform: string) => {
    await launchGame(filePath, platform, resolveLibraryRoot())
    setLastOpened(filePath)
  })

  // Vault Pad's controller add-on, per game and per emulator (main/padAddon.ts)
  registerPadAddonIpc(resolveLibraryRoot, getEmulatorPath, emulatorNameFor)

  // Bridge playtime saves to the renderer so games views can refresh in place
  // without a manual scan: 'saved' ~10 s after the game closes (its first
  // missed check), 'session-ended' once it has stayed gone a minute. Payload
  // is intentionally minimal — the renderer refetches authoritative playtime
  // from the DB.
  const sendPlaytime = (payload: { filePath: string; secondsAdded: number }): void => {
    if (!win.isDestroyed()) win.webContents.send('playtime:updated', payload)
  }
  playtimeEvents.on('saved', sendPlaytime)
  playtimeEvents.on('session-ended', sendPlaytime)

  // ─── YouTube import ───────────────────────────────────────────────────────
  // Music playlists (folders under media/music) for the download picker: each
  // with its track count and the number the next added track will get.
  ipcMain.handle('library:getMusicPlaylists', () => {
    const musicDir = join(resolveLibraryRoot(), 'media', 'music')
    if (!existsSync(musicDir)) return []
    return readdirSync(musicDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => {
        let tracks: string[] = []
        try { tracks = readdirSync(join(musicDir, d.name)).filter((f) => AUDIO_EXTS.has(extname(f).toLowerCase())) } catch { /* unreadable: shown as empty */ }
        return { name: d.name, trackCount: tracks.length, nextNumber: nextTrackNumber(tracks) }
      })
      .sort((a, b) => a.name.localeCompare(b.name))
  })

  // Resolve a music playlist by name to its folder, refusing anything that is
  // not a plain folder name (the renderer checks too; this is the backstop),
  // and record the artist on a playlist that is given one.
  function musicPlaylistDir(playlist: string, artist?: string): string {
    const musicDir = join(resolveLibraryRoot(), 'media', 'music')
    const existing = existsSync(musicDir)
      ? readdirSync(musicDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
      : []
    if (!existing.includes(playlist)) {
      const check = checkPlaylistName(playlist, existing)
      if (!check.ok) throw new Error('error' in check ? check.error : `A playlist called “${check.existing}” already exists.`)
    }
    const dir = join(musicDir, playlist)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    if (artist) {
      // Not worth failing the download over; an unreadable album.json is left as it is.
      try { updateAlbumJson(dir, (d) => ({ ...d, artist })) } catch (err) { console.warn('[music import] artist not saved:', err) }
    }
    return dir
  }

  function nextTrackIn(dir: string): number {
    return nextTrackNumber(readdirSync(dir).filter((f) => AUDIO_EXTS.has(extname(f).toLowerCase())))
  }

  ipcMain.handle('library:downloadYouTube', async (
    _event,
    { urls, playlist, artist }: { urls: { url: string; title: string; artist?: string }[]; playlist: string; artist?: string }
  ) => {
    const albumPath = musicPlaylistDir(playlist, artist)
    const nextTrack = nextTrackIn(albumPath)

    const root = resolveLibraryRoot()
    const ytdlpPath = getToolPath(root, 'yt-dlp')
    logYtDlp(root, 'music', `start: ${urls.length} track(s), tool=${ytdlpPath}${ytdlpPath === 'yt-dlp' ? ' (PATH lookup — bundled yt-dlp.exe missing on drive!)' : ''}`)

    // One attempt at one track. Resolves rather than rejects so the retry loop
    // below can inspect the outcome — same shape as the video handler's runAttempt.
    const runAttempt = (i: number, url: string, outTemplate: string): Promise<{ code: number; stderr: string }> => {
      return new Promise((resolve) => {
        const proc = spawn(ytdlpPath, [
          '-x', '--audio-format', 'mp3', '--audio-quality', '0',
          '--newline', '--no-playlist', '--no-update', '-o', outTemplate, url
        ])
        let stderrBuf = ''

        proc.stdout.on('data', (chunk: Buffer) => {
          const text = chunk.toString()
          const m = text.match(/\[download\]\s+([\d.]+)%/)
          if (m) {
            win.webContents.send('download:progress', {
              index: i, total: urls.length, url, status: 'downloading', percent: parseFloat(m[1])
            })
          }
          if (text.includes('[ExtractAudio]')) {
            win.webContents.send('download:progress', {
              index: i, total: urls.length, url, status: 'converting', percent: 100
            })
          }
        })

        proc.stderr.on('data', (chunk: Buffer) => { stderrBuf += chunk.toString() })

        proc.on('error', (err) => {
          // Spawn failure (yt-dlp.exe missing, EACCES) — a retry cannot fix it.
          console.error('[yt-dlp music] spawn error', url, err)
          logYtDlp(root, 'music', `spawn error for ${url}: ${String(err)}`)
          resolve({ code: SPAWN_FAILED, stderr: String(err) })
        })

        proc.on('close', (code) => resolve({ code: code ?? -1, stderr: stderrBuf }))
      })
    }

    for (let i = 0; i < urls.length; i++) {
      const { url, title, artist: trackArtist } = urls[i]
      const trackNum = (nextTrack + i).toString().padStart(2, '0')
      const suffix = trackArtist ? ` - ${templateSafe(trackArtist)}` : ''
      const outTemplate = join(albumPath, `${trackNum} - ${templateSafe(title)}${suffix}.%(ext)s`)

      // Breathing room between consecutive tracks (never before the first).
      if (i > 0) await sleep(MUSIC_TRACK_GAP_MS)

      let code = SPAWN_FAILED
      let stderr = ''
      let attemptsUsed = 0
      for (let attempt = 1; attempt <= MUSIC_MAX_ATTEMPTS; attempt++) {
        attemptsUsed = attempt
        // Logged per attempt, not per batch, so each attempt's duration and
        // outcome are recoverable from the log afterwards.
        logYtDlp(root, 'music', `track ${i + 1}/${urls.length} attempt ${attempt}/${MUSIC_MAX_ATTEMPTS}: ${url}`)
        // Re-sent on every attempt so the row resets from any partial progress
        // the failed attempt had already reported.
        win.webContents.send('download:progress', { index: i, total: urls.length, url, status: 'downloading', percent: 0 })

        ;({ code, stderr } = await runAttempt(i, url, outTemplate))

        if (code === 0) break
        if (code === SPAWN_FAILED || !isRetryableYtDlpError(stderr)) break
        if (attempt === MUSIC_MAX_ATTEMPTS) break

        const waitMs = MUSIC_RETRY_BACKOFF_MS[attempt - 1] ?? MUSIC_RETRY_BACKOFF_MS[MUSIC_RETRY_BACKOFF_MS.length - 1]
        logYtDlp(root, 'music', `transient failure, retrying in ${waitMs / 1000}s: ${url}`)
        await sleep(waitMs)
      }

      // Terminal status only — intermediate failures never reach the renderer,
      // so a track that recovers on retry looks like a clean success to the user.
      if (code === 0) {
        logYtDlp(root, 'music', `ok: ${url} (attempt ${attemptsUsed}/${MUSIC_MAX_ATTEMPTS})`)
      } else if (code === SPAWN_FAILED) {
        // runAttempt already logged the underlying spawn error in full. Don't
        // echo the internal sentinel as if it were a yt-dlp exit code.
        logYtDlp(root, 'music', `giving up, could not run yt-dlp: ${url}`)
      } else {
        console.error(`[yt-dlp music] exit ${code} for ${url}\n${stderr.trim()}`)
        logYtDlp(root, 'music', `exit ${code} for ${url} after ${attemptsUsed} attempt(s)\n${stderr.trim()}`)
      }
      win.webContents.send('download:progress', {
        index: i, total: urls.length, url, status: code === 0 ? 'done' : 'error', percent: 100,
        error: code === 0 ? undefined : stderr.trim().split('\n').slice(-3).join(' | ')
      })
    }

    return { success: true }
  })

  ipcMain.handle('library:downloadYouTubePlaylist', async (
    _event,
    { url, playlist, artist }: { url: string; playlist: string; artist?: string }
  ) => {
    const albumPath = musicPlaylistDir(playlist, artist)

    const root = resolveLibraryRoot()
    const ytdlpPath = getToolPath(root, 'yt-dlp')
    // Added to a playlist that already has tracks, the YouTube playlist's
    // numbers continue after them; they used to restart at 01 and collide.
    const outTemplate = join(albumPath, `${playlistIndexField(nextTrackIn(albumPath))} - %(title)s.%(ext)s`)
    logYtDlp(root, 'playlist', `start: ${url}, tool=${ytdlpPath}${ytdlpPath === 'yt-dlp' ? ' (PATH lookup — bundled yt-dlp.exe missing on drive!)' : ''}`)

    let currentItem = -1  // -1 = no track started yet
    let totalItems = 0
    let lineBuffer = ''

    await new Promise<void>((resolve) => {
      const proc = spawn(ytdlpPath, [
        '-x', '--audio-format', 'mp3', '--audio-quality', '0',
        '--yes-playlist', '--newline', '--no-update',
        '-o', outTemplate, url
      ])
      let stderrBuf = ''
      proc.stderr.on('data', (chunk: Buffer) => { stderrBuf += chunk.toString() })

      proc.stdout.on('data', (chunk: Buffer) => {
        lineBuffer += chunk.toString()
        const lines = lineBuffer.split('\n')
        lineBuffer = lines.pop() ?? ''

        for (const text of lines) {
          // "Downloading item 3 of 12" — mark previous track done, start next
          const itemMatch = text.match(/Downloading item (\d+) of (\d+)/)
          if (itemMatch) {
            const newItem = parseInt(itemMatch[1], 10) - 1  // 0-based
            totalItems = parseInt(itemMatch[2], 10)
            // Mark the previous track as done before starting the next
            if (currentItem >= 0) {
              win.webContents.send('download:progress', {
                index: currentItem, total: totalItems, url, status: 'done', percent: 100
              })
            }
            currentItem = newItem
            win.webContents.send('download:progress', {
              index: currentItem, total: totalItems, url, status: 'downloading', percent: 0
            })
          }

          const pctMatch = text.match(/\[download\]\s+([\d.]+)%/)
          if (pctMatch && currentItem >= 0) {
            win.webContents.send('download:progress', {
              index: currentItem, total: Math.max(totalItems, 1), url, status: 'downloading', percent: parseFloat(pctMatch[1])
            })
          }

          if (text.includes('[ExtractAudio]') && currentItem >= 0) {
            win.webContents.send('download:progress', {
              index: currentItem, total: Math.max(totalItems, 1), url, status: 'converting', percent: 100
            })
          }
        }
      })

      proc.on('error', (err) => {
        console.error('[yt-dlp playlist] spawn error', url, err)
        logYtDlp(root, 'playlist', `spawn error for ${url}: ${String(err)}`)
        win.webContents.send('download:progress', {
          index: Math.max(currentItem, 0), total: Math.max(totalItems, 1), url, status: 'error', percent: 0, error: String(err)
        })
        resolve()
      })
      proc.on('close', (code) => {
        if (code !== 0) {
          console.error(`[yt-dlp playlist] exit ${code} for ${url}\n${stderrBuf.trim()}`)
          logYtDlp(root, 'playlist', `exit ${code} for ${url}\n${stderrBuf.trim()}`)
        } else {
          logYtDlp(root, 'playlist', `ok: ${url}`)
        }
        // Mark the final track done (or errored)
        if (currentItem >= 0) {
          win.webContents.send('download:progress', {
            index: currentItem, total: Math.max(totalItems, 1), url,
            status: code === 0 ? 'done' : 'error', percent: 100,
            error: code === 0 ? undefined : stderrBuf.trim().split('\n').slice(-3).join(' | ')
          })
        }
        resolve()
      })
    })

    return { success: true }
  })

  // ─── Controller bindings ──────────────────────────────────────────────────
  ipcMain.handle('controller:getBindings', () => getBindings())
  ipcMain.handle('controller:setBindings', (_event, bindings: ControllerBinding[]) => setBindings(bindings))
  ipcMain.handle('controller:resetBindings', () => resetBindings())

  // ─── Keyboard bindings ────────────────────────────────────────────────────
  ipcMain.handle('keyboard:getBindings', () => getKeyboardBindings())
  ipcMain.handle('keyboard:setBindings', (_event, bindings: KeyboardBinding[]) => setKeyboardBindings(bindings))
  ipcMain.handle('keyboard:resetBindings', () => resetKeyboardBindings())

  // ─── System info ─────────────────────────────────────────────────────────
  // Cached after first call — hardware doesn't change during a session
  let cachedSystemInfo: {
    platform: string; ramGB: number; cpuModel: string; cpuCores: number
    cpuFeatures: { avx: boolean | null; avx2: boolean | null }
    gpus: { name: string; vramMB: number; dedicated: boolean }[]
  } | null = null

  ipcMain.handle('system:getInfo', async () => {
    if (cachedSystemInfo) return cachedSystemInfo

    const ramGB    = Math.round(totalmem() / (1024 ** 3))
    const cpuList  = cpus()
    const cpuModel = cpuList[0]?.model?.trim().replace(/\s+/g, ' ') ?? 'Unknown'
    const cpuCores = cpuList.length

    let gpus: { name: string; vramMB: number; dedicated: boolean }[] = []
    // null = unknown. macOS stays unknown: PC games there run under Rosetta,
    // which supplies AVX/AVX2 itself on recent macOS.
    let cpuFeatures: { avx: boolean | null; avx2: boolean | null } = { avx: null, avx2: null }

    if (process.platform === 'win32') {
      try {
        // One PowerShell run for both, since each spawn stalls the main process.
        // GPUs: Win32_VideoController.AdapterRAM is a UINT32 — caps at 4 GB
        // regardless of actual VRAM. Read the 64-bit qwMemorySize from the
        // display class registry instead so 8/12/16/24 GB cards report correctly.
        // CPU: kernel32's IsProcessorFeaturePresent with PF_SSE4_1 (37),
        // PF_AVX (39) and PF_AVX2 (40). Windows builds that predate the newer
        // flags answer false for all of them, so a false SSE4.1 — which every
        // x64 CPU since 2008 has — means the answer is unknown, not "no AVX".
        const stdout = await new Promise<string>((resolve) => {
          let out = ''
          const ps = spawn('powershell', [
            '-NoProfile', '-Command',
            [
              "$g = Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\*' -ErrorAction SilentlyContinue | Where-Object { $_.DriverDesc -and $_.PSChildName -match '^\\d{4}$' } | Select-Object @{n='Name';e={$_.DriverDesc}}, @{n='AdapterRAM';e={[int64]$_.'HardwareInformation.qwMemorySize'}}",
              '$f = $null',
              "try { Add-Type -Namespace VaultCpu -Name Features -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern bool IsProcessorFeaturePresent(uint feature);' -ErrorAction Stop; $f = @{ sse41 = [VaultCpu.Features]::IsProcessorFeaturePresent(37); avx = [VaultCpu.Features]::IsProcessorFeaturePresent(39); avx2 = [VaultCpu.Features]::IsProcessorFeaturePresent(40) } } catch {}",
              '@{ gpus = @($g | Where-Object { $_ }); cpu = $f } | ConvertTo-Json -Compress -Depth 4'
            ].join('; ')
          ])
          ps.stdout.on('data', (d: Buffer) => { out += d.toString() })
          ps.on('close', () => resolve(out.trim()))
          ps.on('error', () => resolve(''))
          setTimeout(() => { ps.kill(); resolve('') }, 8000)
        })
        if (stdout) {
          const raw = JSON.parse(stdout) as { gpus?: unknown; cpu?: { sse41?: boolean; avx?: boolean; avx2?: boolean } | null }
          const arr = (Array.isArray(raw.gpus) ? raw.gpus : raw.gpus ? [raw.gpus] : []) as { Name?: string; AdapterRAM?: number }[]
          gpus = arr.filter(Boolean).map((g) => {
            const name    = g.Name ?? ''
            const vramMB  = Math.round((g.AdapterRAM ?? 0) / (1024 ** 2))
            const dedicated = vramMB > 1024 && /nvidia|geforce|quadro|radeon\s+rx|radeon\s+pro|radeon\s+vega|intel\s+arc/i.test(name)
            return { name, vramMB, dedicated }
          })
          if (raw.cpu?.sse41 === true) {
            cpuFeatures = { avx: raw.cpu.avx === true, avx2: raw.cpu.avx2 === true }
          }
        }
      } catch { /* non-fatal */ }
    }

    cachedSystemInfo = { platform: process.platform as string, ramGB, cpuModel, cpuCores, cpuFeatures, gpus }
    return cachedSystemInfo
  })

  ipcMain.handle('system:getGameRequirements', (_event, exePath: string) => readGameRequirements(exePath))

  ipcMain.handle('system:getAppInfo', async () => {
    const root = resolveLibraryRoot()

    const version = app.getVersion()

    const runtime = {
      electron: process.versions.electron ?? 'unknown',
      node:     process.versions.node     ?? 'unknown',
      chrome:   process.versions.chrome   ?? 'unknown'
    }

    const memoryMB = Math.round(process.memoryUsage().rss / (1024 * 1024))

    let dbSize = 0
    try { dbSize = statSync(getDbPath()).size } catch { /* db not created yet */ }

    const ffprobePath = getToolPath(root, 'ffprobe')
    const ytdlpPath   = getToolPath(root, 'yt-dlp')
    const tools = {
      ffprobe: existsSync(ffprobePath),
      ytdlp:   existsSync(ytdlpPath)
    }

    const stats = await getDriveStats(root)
    const driveInfo = stats ? { freeBytes: stats.freeBytes, totalBytes: stats.totalBytes } : null

    return { version, runtime, memoryMB, dbSize, tools, driveInfo }
  })

  // ─── Cold-store drive label config ────────────────────────────────────────
  // (Sync IPC retained for the cold-store label flow; the legacy mirror sync
  // was retired in Phase 5 — additive sync now lives on the Storage page.)
  ipcMain.handle('sync:getBackupLabel', () => getConfig('backupLabel'))
  ipcMain.handle('sync:setBackupLabel', (_event, label: string) => setConfig('backupLabel', label))
  ipcMain.handle('sync:findDrive', (_event, label: string) => findDriveByLabelAsync(label))

  // ─── Storage (cold-store sync) ────────────────────────────────────────────

  // Folder-size cache for the Storage page. Persists for the app session; invalidated
  // by transfer operations (Phase 4). Keyed by absolute path.
  const folderSizeCache = new Map<string, number>()

  function dirSize(absPath: string): number {
    const cached = folderSizeCache.get(absPath)
    if (cached !== undefined) return cached
    let total = 0
    try {
      for (const entry of readdirSync(absPath, { withFileTypes: true })) {
        const child = join(absPath, entry.name)
        try {
          if (entry.isDirectory()) {
            total += dirSize(child)
          } else if (entry.isFile()) {
            total += statSync(child).size
          }
        } catch { /* skip unreadable entries */ }
      }
    } catch { /* unreadable dir */ }
    folderSizeCache.set(absPath, total)
    return total
  }

  /** Resolve the root of a drive by side ("vault" or "cold"). null if unavailable. */
  async function resolveStorageRoot(side: 'vault' | 'cold'): Promise<string | null> {
    if (side === 'vault') return resolveLibraryRoot()
    const backupLabel = getConfig('backupLabel')
    if (!backupLabel) return null
    return findDriveByLabelAsync(backupLabel)
  }

  ipcMain.handle('storage:getDrives', async () => {
    const vaultRoot = resolveLibraryRoot()
    const backupLabel = getConfig('backupLabel')
    // The sidebar asks for this every minute. A blocking lookup here froze the
    // whole app for seconds each time the cold-store drive was unplugged.
    const coldRoot = backupLabel ? await findDriveByLabelAsync(backupLabel) : null

    const [vault, cold] = await Promise.all([
      getDriveStats(vaultRoot),
      coldRoot ? getDriveStats(coldRoot) : Promise.resolve(null)
    ])

    return {
      vault: vault ? { label: getConfig('libraryLabel'), ...vault } : null,
      cold:  cold  ? { label: backupLabel, ...cold }  : null,
      coldConfigured: !!backupLabel,
      rsyncAvailable: isRsyncAvailable()
    }
  })

  /**
   * List immediate folder children of `<driveRoot>/media/<relPath>`.
   * relPath is a forward-slash path under media/, '' for the media/ root itself.
   * Sizes are recursive byte sums (cached). Returns null if drive unavailable
   * or the path doesn't exist.
   */
  ipcMain.handle('storage:listFolder', async (
    _event,
    { side, relPath }: { side: 'vault' | 'cold'; relPath: string }
  ) => {
    const root = await resolveStorageRoot(side)
    if (!root) return null
    const mediaRoot = join(root, 'media')
    const target = relPath ? join(mediaRoot, ...relPath.split('/').filter(Boolean)) : mediaRoot
    if (!existsSync(target)) return null

    let entries: import('fs').Dirent[]
    try {
      entries = readdirSync(target, { withFileTypes: true })
    } catch { return null }

    const folders = entries
      .filter((e) => e.isDirectory())
      .map((e) => ({
        name: e.name,
        relPath: relPath ? `${relPath}/${e.name}` : e.name,
        size: dirSize(join(target, e.name))
      }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))

    return { root, mediaRoot, relPath, folders }
  })

  ipcMain.handle('storage:checkConflicts', async (
    _event,
    { items, destSide }: { items: { side: TransferSide; relPath: string }[]; destSide: TransferSide }
  ) => {
    const vaultRoot = resolveLibraryRoot()
    const coldRoot = await resolveStorageRoot('cold')
    return checkConflicts(items, destSide, vaultRoot, coldRoot)
  })

  ipcMain.handle('storage:runTransfer', async (_event, req: TransferRequest) => {
    const vaultRoot = resolveLibraryRoot()
    const coldRoot = await resolveStorageRoot('cold')
    const result = await runTransfer(req, vaultRoot, coldRoot, win)
    // Invalidate folder-size cache for any affected paths — quickest is full clear.
    folderSizeCache.clear()
    return result
  })

  ipcMain.handle('storage:getFolderSize', async (
    _event,
    { side, relPath }: { side: TransferSide; relPath: string }
  ) => {
    const root = await resolveStorageRoot(side)
    if (!root) return null
    const abs = join(root, 'media', ...relPath.split('/').filter(Boolean))
    if (!existsSync(abs)) return null
    return { bytes: dirSize(abs) }
  })

  // Server-side concurrency guard + cooldown for the additive sync.
  // Without this, a second click (or any caller that bypasses the UI's
  // `transferActive` flag) could spawn a second robocopy against the same
  // tree. Multi-threaded enumeration of the same exFAT volume from two
  // robocopy processes has been linked to exfat.sys kernel faults — keep
  // this lock even when the renderer believes it's blocking double-clicks.
  let syncInProgress = false
  let lastSyncCompletedAt = 0
  const SYNC_COOLDOWN_MS = 3000

  ipcMain.handle('storage:syncNewItems', async () => {
    if (syncInProgress) {
      throw new Error('A sync is already running.')
    }
    const sinceLast = Date.now() - lastSyncCompletedAt
    if (sinceLast < SYNC_COOLDOWN_MS) {
      throw new Error(`Please wait ${Math.ceil((SYNC_COOLDOWN_MS - sinceLast) / 1000)}s before syncing again.`)
    }
    const vaultRoot = resolveLibraryRoot()
    const coldRoot = await resolveStorageRoot('cold')
    if (!coldRoot) throw new Error('Cold-store drive not detected. Plug it in and refresh.')
    syncInProgress = true
    try {
      const result = await runAdditiveSync(vaultRoot, coldRoot, win)
      folderSizeCache.clear()
      return result
    } finally {
      syncInProgress = false
      lastSyncCompletedAt = Date.now()
    }
  })

  // ─── CBZ Reader ────────────────────────────────────────────────────────────

  // Serve individual pages directly from the in-memory ZIP — no disk writes, no blocking
  /** Decompress one page without blocking the main process. */
  function readPage(open: OpenCbz, index: number): Promise<Buffer> {
    const hit = open.pageCache.get(index)
    if (hit) {
      // Refresh recency so the eviction loop reaches this page last.
      open.pageCache.delete(index)
      open.pageCache.set(index, hit)
      return Promise.resolve(hit)
    }
    return new Promise((resolve, reject) => {
      // getData() inflates synchronously and costs ~14 ms on this library's
      // larger pages. With every page of a volume requested at once that was
      // seconds of blocked main process, stalling scroll and input alike.
      open.entries[index].getDataAsync((data, err) => {
        if (err || !data) return reject(new Error(err || 'empty page'))
        open.pageCache.set(index, data)
        open.pageCacheBytes += data.length
        while (open.pageCacheBytes > CBZ_PAGE_CACHE_BYTES && open.pageCache.size > 1) {
          const oldest = open.pageCache.keys().next().value as number
          open.pageCacheBytes -= open.pageCache.get(oldest)!.length
          open.pageCache.delete(oldest)
        }
        resolve(data)
      })
    })
  }

  protocol.handle('cbz', async (request) => {
    try {
      // cbz://<token>/<index> — the token identifies one opened volume.
      const url = new URL(request.url)
      const token = url.hostname
      const index = parseInt(url.pathname.replace(/^\//, ''), 10)
      const open = openCbzFiles.get(token)
      if (!open || isNaN(index) || index < 0 || index >= open.entries.length) {
        return new Response(null, { status: 404 })
      }

      const entry = open.entries[index]
      const ext = entry.name.split('.').pop()?.toLowerCase() ?? 'jpg'
      const mime = (ext === 'jpg' || ext === 'jpeg') ? 'image/jpeg' : `image/${ext}`

      const data = await readPage(open, index)
      return new Response(data, {
        headers: {
          'Content-Type': mime,
          'Content-Length': String(data.length),
          // Safe to cache now that the token pins the URL to one volume at one
          // mtime: a different or edited file yields a different token.
          'Cache-Control': 'private, max-age=3600'
        }
      })
    } catch {
      return new Response(null, { status: 500 })
    }
  })

  // ─── YouTube videos ───────────────────────────────────────────────────────

  ipcMain.handle('youtube:getPlaylists', () => {
    const root = resolveLibraryRoot()
    const youtubeDir = join(root, 'media', 'youtube')
    if (!existsSync(youtubeDir)) return []
    return readdirSync(youtubeDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort()
  })

  ipcMain.handle('youtube:getPlaylistCovers', (): Record<string, string | null> =>
    listPlaylistCovers(resolveLibraryRoot())
  )


  ipcMain.handle('youtube:downloadVideo', async (
    _event,
    { urls, playlistName }: { urls: { url: string; title: string }[]; playlistName: string | null }
  ) => {
    const root = resolveLibraryRoot()
    const youtubeDir = join(root, 'media', 'youtube')
    if (playlistName) {
      // Backstop for the renderer's own check: a new playlist must be a plain
      // folder name (a "/" would make a subfolder; ":" or "?" fail on exFAT).
      const existing = existsSync(youtubeDir)
        ? readdirSync(youtubeDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
        : []
      if (!existing.includes(playlistName)) {
        const check = checkPlaylistName(playlistName, existing)
        if (!check.ok) throw new Error('error' in check ? check.error : `A playlist called “${check.existing}” already exists.`)
      }
    }
    const targetDir = playlistName ? join(youtubeDir, playlistName) : youtubeDir
    if (!existsSync(targetDir)) mkdirSync(targetDir, { recursive: true })

    const ytdlpPath = getToolPath(root, 'yt-dlp')
    const cookiesPath = getCookiesPath(root)
    // yt-dlp tries to write the cookies file back after each run (refreshed tokens).
    // Our drive copy lives in app/ which apply-icon.js marks +hidden, and Windows
    // refuses to atomically replace a hidden file from a non-hidden temp. Solve by
    // copying to OS tmpdir for the duration of this batch.
    let tmpCookiesPath: string | null = null
    if (existsSync(cookiesPath)) {
      tmpCookiesPath = join(tmpdir(), `vault-yt-cookies-${process.pid}-${Date.now()}.txt`)
      // Read+write (not copyFileSync) — copyFileSync preserves the +h attribute
      // on Windows, and yt-dlp's atomic writeback fails when replacing a hidden file.
      writeFileSync(tmpCookiesPath, readFileSync(cookiesPath, 'utf-8'), 'utf-8')
    }
    // YouTube wraps format URLs in obfuscated JS challenges (n-sig, signature).
    // yt-dlp delegates these to a JS runtime — deno is the default. Without it,
    // only thumbnails come back. We bundle deno.exe alongside yt-dlp on the drive.
    const denoPath = getToolPath(root, 'deno')
    const denoArgs = denoPath !== 'deno' ? ['--js-runtimes', `deno:${denoPath}`] : []
    const outTemplate = join(targetDir, '%(title)s.%(ext)s')
    logYtDlp(root, 'video', `start: ${urls.length} video(s), playlist=${playlistName ?? '(none)'}, tool=${ytdlpPath}${ytdlpPath === 'yt-dlp' ? ' (PATH lookup — bundled yt-dlp.exe missing on drive!)' : ''}, cookies=${tmpCookiesPath ? 'available' : 'none'}, deno=${denoArgs.length ? denoPath : 'no'}`)

    const runAttempt = (i: number, url: string, useCookies: boolean): Promise<{ code: number; stderr: string }> => {
      return new Promise((resolve) => {
        const cookiesArgs = useCookies && tmpCookiesPath ? ['--cookies', tmpCookiesPath] : []
        const proc = spawn(ytdlpPath, [
          '--format', 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best',
          '--merge-output-format', 'mp4',
          '--write-thumbnail', '--convert-thumbnails', 'jpg',
          // No --extractor-args player_client: yt-dlp's own default clients are
          // the ones its maintainers keep working as YouTube changes. Pinning
          // tv,web_safari (1.20.0's cookie-free age-gate workaround) broke every
          // video download by 2026-11: tv answered "The page needs to be
          // reloaded" and web_safari offered no usable formats, while the
          // defaults, as music downloads use, still worked with the same
          // yt-dlp. Age-gated videos are covered by the cookies retry below.
          '--age-limit', '99',
          ...cookiesArgs,
          ...denoArgs,
          '--newline', '--no-playlist', '--no-update',
          '-o', outTemplate, url
        ])
        let stderrBuf = ''
        proc.stderr.on('data', (chunk: Buffer) => { stderrBuf += chunk.toString() })

        proc.stdout.on('data', (chunk: Buffer) => {
          const text = chunk.toString()
          const m = text.match(/\[download\]\s+([\d.]+)%/)
          if (m) {
            win.webContents.send('download:progress', {
              index: i, total: urls.length, url, status: 'downloading', percent: parseFloat(m[1])
            })
          }
          if (text.includes('[Merger]') || text.includes('[ffmpeg]')) {
            win.webContents.send('download:progress', {
              index: i, total: urls.length, url, status: 'converting', percent: 100
            })
          }
        })

        proc.on('error', (err) => {
          logYtDlp(root, 'video', `spawn error for ${url}: ${String(err)}`)
          resolve({ code: -1, stderr: String(err) })
        })
        proc.on('close', (code) => {
          resolve({ code: code ?? -1, stderr: stderrBuf })
        })
      })
    }

    /**
     * Fetch subtitles for a video that has already downloaded successfully.
     *
     * Deliberately a separate pass rather than flags on the main download:
     * YouTube rate-limits the caption endpoint hard (HTTP 429 after only a few
     * requests), and a caption failure inside the main call aborts the whole
     * thing — losing the video over a subtitle. Here a failure is logged and
     * ignored, so the video is always kept.
     *
     * --sub-langs lists the real English codes rather than a glob. 'en.*' also
     * matches YouTube's auto-translated en-fr, en-ko, en-ja … variants, which
     * pulls a dozen redundant files per video and trips the caption rate limit;
     * bare 'en' is too narrow and silently skips uploads whose English track is
     * filed as en-US (observed on this library, where an uploader's own English
     * subtitles were missed entirely).
     *
     * --write-subs takes the uploader's own subtitles; --write-auto-subs falls
     * back to machine transcription when the uploader provided none. The file
     * lands beside the video as "<title>.en.srt", which mpv loads on its own.
     */
    const runSubtitles = (url: string, useCookies: boolean): Promise<void> => {
      return new Promise((resolve) => {
        const cookiesArgs = useCookies && tmpCookiesPath ? ['--cookies', tmpCookiesPath] : []
        const proc = spawn(ytdlpPath, [
          '--skip-download',
          '--write-subs', '--write-auto-subs', '--sub-langs', 'en,en-US,en-GB,en-orig', '--convert-subs', 'srt',
          ...cookiesArgs,
          ...denoArgs,
          '--newline', '--no-playlist', '--no-update',
          '-o', outTemplate, url
        ])
        let err = ''
        proc.stderr.on('data', (chunk: Buffer) => { err += chunk.toString() })
        proc.on('error', (e) => { logYtDlp(root, 'video', `subtitle spawn error for ${url}: ${String(e)}`); resolve() })
        proc.on('close', (code) => {
          logYtDlp(root, 'video', code === 0
            ? `subtitles ok: ${url}`
            : `subtitles unavailable (exit ${code}, video kept): ${url}${err.trim() ? " — " + err.trim().slice(-160) : ""}`)
          resolve()
        })
      })
    }

    for (let i = 0; i < urls.length; i++) {
      const { url } = urls[i]
      win.webContents.send('download:progress', { index: i, total: urls.length, url, status: 'downloading', percent: 0 })

      // First pass — no cookies (keeps account fingerprint off most downloads).
      let { code, stderr } = await runAttempt(i, url, false)
      let kind = code === 0 ? undefined : classifyYtDlpError(stderr)

      // Retry with cookies if the failure is one cookies actually fix.
      if (code !== 0 && tmpCookiesPath && (kind === 'age-restricted' || kind === 'bot-check')) {
        logYtDlp(root, 'video', `retrying with cookies (${kind}): ${url}`)
        win.webContents.send('download:progress', { index: i, total: urls.length, url, status: 'downloading', percent: 0 })
        ;({ code, stderr } = await runAttempt(i, url, true))
        kind = code === 0 ? undefined : classifyYtDlpError(stderr)
      }

      if (code === 0) {
        logYtDlp(root, 'video', `ok: ${url}`)
        // Best-effort; never allowed to change the outcome reported below.
        await runSubtitles(url, false)
      } else {
        logYtDlp(root, 'video', `exit ${code} for ${url}\n${stderr.trim()}`)
      }
      win.webContents.send('download:progress', {
        index: i, total: urls.length, url,
        status: code === 0 ? 'done' : 'error', percent: 100,
        error: code === 0 ? undefined : stderr.trim().split('\n').slice(-3).join(' | '),
        errorKind: kind
      })
    }

    if (tmpCookiesPath && existsSync(tmpCookiesPath)) {
      try { unlinkSync(tmpCookiesPath) } catch { /* best-effort cleanup */ }
    }

    return { success: true }
  })

  // ─── YouTube cookies ──────────────────────────────────────────────────────

  ipcMain.handle('youtube:getCookieStatus', (): CookieStatus => {
    return readCookieStatus(resolveLibraryRoot())
  })

  ipcMain.handle('youtube:refreshCookies', async (): Promise<CookieStatus> => {
    const root = resolveLibraryRoot()
    // Persistent partition so cookies survive between refresh attempts — user
    // doesn't have to re-sign-in if they cancel and try again.
    const ses = session.fromPartition('persist:yt-auth', { cache: true })
    const authWin = new BrowserWindow({
      width: 520,
      height: 720,
      title: 'Sign in to YouTube — close this window when done',
      autoHideMenuBar: true,
      webPreferences: { session: ses }
    })
    await authWin.loadURL('https://www.youtube.com/')

    await new Promise<void>((resolve) => {
      authWin.once('closed', () => resolve())
    })

    try {
      const all = await ses.cookies.get({})
      const ytCookies = all.filter((c) => {
        const d = (c.domain ?? '').toLowerCase()
        return d.endsWith('youtube.com') || d.endsWith('google.com') || d.endsWith('googlevideo.com')
      })
      writeCookiesFile(root, ytCookies)
      logYtDlp(root, 'cookies', `refreshed: wrote ${ytCookies.length} cookies to ${getCookiesPath(root)}`)
    } catch (err) {
      logYtDlp(root, 'cookies', `refresh failed: ${String(err)}`)
    }
    return readCookieStatus(root)
  })

  ipcMain.handle('manga:openCbz', (_event, filePath: string): string[] => {
    try {
      // Token covers path AND mtime, so re-exporting a chapter invalidates the
      // URLs rather than serving the previous pages from Chromium's cache.
      let mtime = 0
      try { mtime = Math.floor(statSync(filePath).mtimeMs) } catch { /* keep 0 */ }
      const token = createHash('sha1').update(`${filePath}:${mtime}`).digest('hex').slice(0, 16)

      const existing = openCbzFiles.get(token)
      if (existing) {
        // Same volume reopened: keep the decompressed pages we already hold.
        openCbzFiles.delete(token)
        openCbzFiles.set(token, existing)
        return existing.entries.map((_, i) => `cbz://${token}/${i}`)
      }

      const zip = new AdmZip(filePath)
      const entries = zip.getEntries()
        .filter((e) => !e.isDirectory && IMAGE_RE.test(e.name))
        .sort((a, b) => a.entryName.localeCompare(b.entryName, undefined, { numeric: true }))

      openCbzFiles.set(token, { entries, pageCache: new Map(), pageCacheBytes: 0 })
      // Drop the least recently opened volume; these hold real memory.
      while (openCbzFiles.size > MAX_OPEN_CBZ) {
        const oldest = openCbzFiles.keys().next().value as string
        openCbzFiles.delete(oldest)
      }
      return entries.map((_, i) => `cbz://${token}/${i}`)
    } catch (err) {
      console.error('[vault] Failed to open CBZ:', err)
      return []
    }
  })

  ipcMain.handle('manga:closeCbz', () => {
    // Must actually release. The archive buffer is the whole file - 885 MB for
    // a large Berserk volume - so leaving it mapped after the reader closes
    // would retain that for the rest of the session.
    openCbzFiles.clear()
  })
}
