import Database from 'better-sqlite3'
import { app } from 'electron'
import { join, dirname, basename, sep } from 'path'
import { mkdirSync, existsSync, readdirSync, copyFileSync, statSync } from 'fs'
import type { MediaTechInfo } from './mediaInfo'

let db: Database.Database | null = null

/**
 * Startup drive probe. Discriminated union so callers can distinguish
 * "drive isn't plugged in" from "we can't read the mount root because macOS
 * revoked our Removable Volumes permission" — the two failure modes need
 * different user guidance.
 */
export type DriveProbeResult =
  | { ok: true;  root: string }
  | { ok: false; reason: 'not-found' | 'permission-denied' }

let cachedProbe: DriveProbeResult | null = null

function doProbe(): DriveProbeResult {
  // Dev mode has no drive — callers that need a real root should check app.isPackaged first.
  if (!app.isPackaged) return { ok: true, root: process.cwd() }

  if (process.platform === 'win32') {
    // On Windows the app runs from the drive itself — walk up from the exe.
    let dir = dirname(app.getPath('exe'))
    for (let i = 0; i < 10; i++) {
      if (existsSync(join(dir, '.vault'))) return { ok: true, root: dir }
      const parent = dirname(dir)
      if (parent === dir) break // reached filesystem root
      dir = parent
    }
    return { ok: false, reason: 'not-found' }
  }

  // On macOS / Linux the .app lives outside the drive (Applications, DMG, etc.),
  // so walk up from the exe won't find .vault. Scan mounted volumes instead.
  const mountRoots = process.platform === 'darwin'
    ? ['/Volumes']
    : ['/mnt', '/media', '/run/media']

  // On macOS, readdirSync('/Volumes') throws EPERM when the app has lost the
  // Files & Folders → Removable Volumes TCC grant (which decays after OS updates
  // or long sleep). Track that separately from ENOENT so we can surface an
  // actionable error at startup instead of silently falling back to userData.
  let sawPermissionError = false
  for (const root of mountRoots) {
    try {
      for (const entry of readdirSync(root)) {
        const candidate = join(root, entry)
        try {
          if (existsSync(join(candidate, '.vault'))) return { ok: true, root: candidate }
        } catch { /* candidate unreadable — skip */ }
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'EPERM' || code === 'EACCES') sawPermissionError = true
      // ENOENT / other codes: mount root doesn't exist on this system, try next.
    }
  }

  return { ok: false, reason: sawPermissionError ? 'permission-denied' : 'not-found' }
}

/** Startup drive probe with structured error. Cached — result doesn't change at runtime. */
export function probeDrive(): DriveProbeResult {
  if (cachedProbe) return cachedProbe
  cachedProbe = doProbe()
  return cachedProbe
}

/** Legacy shim. Returns the drive root or null; callers that need error detail should use probeDrive(). */
export function findDriveRoot(): string | null {
  if (!app.isPackaged) return null
  const p = probeDrive()
  return p.ok ? p.root : null
}

/**
 * Returns the directory where library.db and app data should be stored.
 * In production: <driveRoot>/app  (travels with the drive)
 * In dev:        <cwd>/dev-data
 *
 * This ensures all persistent data (library metadata, game saves, settings)
 * resides on the external drive and is automatically included in sync.backup.
 * Game save data includes:
 * - Arcade games: snakeHighScore, vaultDelverBest (saved via settings → config table)
 * - YouTube playlists: youtube playlist data (saved when downloader is enabled)
 * - All other application settings (saved via settings → config table)
 */
/** Where mpv's per-video resume positions are kept, beside the database. */
export function getProgressDir(): string {
  return join(getDbDir(), 'progress')
}

/** A file in the data folder beside library.db, e.g. the artwork cache. */
export function getDataPath(name: string): string {
  const dir = getDbDir()
  mkdirSync(dir, { recursive: true })
  return join(dir, name)
}

function getDbDir(): string {
  if (!app.isPackaged) return join(process.cwd(), 'dev-data')
  const driveRoot = findDriveRoot()
  if (driveRoot) return join(driveRoot, 'data')
  // No fallback. The startup guard in main/index.ts is expected to catch a
  // missing drive before any DB code runs. Throwing here means a bug in that
  // guard surfaces immediately, instead of silently writing a phantom DB to
  // userData that then WAL-recovers into an endless spinner on next launch.
  throw new Error('Vault drive not found — startup guard should have caught this before any DB access.')
}

function getDb(): Database.Database {
  if (db) return db

  const dbDir = getDbDir()
  mkdirSync(dbDir, { recursive: true })
  const dbPath = join(dbDir, 'library.db')

  // One-time migration: if no db at new location but old one exists in /app, copy it over
  if (!existsSync(dbPath)) {
    const driveRoot = findDriveRoot()
    if (driveRoot) {
      const oldDb = join(driveRoot, 'app', 'library.db')
      if (existsSync(oldDb)) {
        try { copyFileSync(oldDb, dbPath) } catch { /* best-effort */ }
      }
    }
  }

  db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  // Keep the WAL from sitting at its high-water size between checkpoints, and
  // fold in whatever a killed session left behind: until a checkpoint runs,
  // library.db keeps its old size on disk however much was freed.
  db.pragma('journal_size_limit = 4194304')
  try { db.pragma('wal_checkpoint(TRUNCATE)') } catch { /* busy: next checkpoint will do */ }

  db.exec(`
    CREATE TABLE IF NOT EXISTS config (
      key   TEXT PRIMARY KEY,
      value TEXT
    );

    CREATE TABLE IF NOT EXISTS media_items (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      title         TEXT NOT NULL,
      year          INTEGER,
      category      TEXT NOT NULL,
      file_path     TEXT NOT NULL UNIQUE,
      poster_path   TEXT,
      description   TEXT,
      genre         TEXT,
      platform      TEXT,
      executable    TEXT,
      file_modified INTEGER DEFAULT 0,
      updated_at    INTEGER DEFAULT (unixepoch())
    );

    CREATE INDEX IF NOT EXISTS idx_media_category ON media_items(category);
  `)

  db.exec(`
    CREATE TABLE IF NOT EXISTS favourites (
      album_path TEXT PRIMARY KEY
    );

    -- Series the user is watching for new chapters (Manga/Comics page row).
    -- Keyed by watchKey (watchlistKey.ts): the folder's path inside the
    -- library, so it survives drive letters and the Mac. checked_at is when
    -- they last said "checked for new chapters"; NULL until the first time.
    CREATE TABLE IF NOT EXISTS watchlist (
      series_key TEXT PRIMARY KEY,
      added_at   INTEGER NOT NULL,
      checked_at INTEGER
    );

    -- What MangaUpdates said about a series the last time it was checked
    -- (mangaUpdates.ts), keyed like watchlist. mu_id is kept so later checks
    -- skip the title search. ongoing: 1 running/hiatus, 0 finished, NULL unknown.
    CREATE TABLE IF NOT EXISTS series_meta (
      series_key TEXT PRIMARY KEY,
      mu_id      TEXT NOT NULL,
      mu_title   TEXT NOT NULL,
      status     TEXT NOT NULL,
      ongoing    INTEGER,
      latest     REAL,
      fetched_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dir_mtimes (
      dir_path TEXT PRIMARY KEY,
      mtime    INTEGER NOT NULL
    );

    -- Separated from media_items so playtime survives orphan cleanup of a
    -- media row. Otherwise a Mac-side scan that transiently drops PC-game
    -- rows would nuke every session count on the next Force Rescan.
    CREATE TABLE IF NOT EXISTS game_playtime (
      file_path    TEXT PRIMARY KEY,
      play_seconds INTEGER NOT NULL DEFAULT 0
    );

    -- Games the user marked as finished, keyed by gameKey (gameKey.ts).
    -- finished_at is when the game was last played at the time it was marked;
    -- NULL when Vault never saw it played.
    CREATE TABLE IF NOT EXISTS finished_games (
      game_key    TEXT PRIMARY KEY,
      finished_at INTEGER
    );

    -- Legacy: artwork now lives in cache.db (see cacheDb.ts), and anything
    -- found here is moved there on startup, leaving the table empty. It is
    -- kept, not dropped, so an older build opening this library still finds
    -- the table it expects and simply regenerates its artwork.
    CREATE TABLE IF NOT EXISTS thumbnails (
      source_path  TEXT PRIMARY KEY,
      source_mtime INTEGER NOT NULL,
      width        INTEGER NOT NULL,
      data         BLOB    NOT NULL
    );

    -- Where each video was left off (see playbackProgress.ts). mpv reports it
    -- in a small file that is folded in here and deleted, for the same 2 MB
    -- allocation unit reason as the thumbnails: one file per video would burn
    -- a cluster each. Keyed by a hash of the path relative to the library
    -- root, the name mpv's file carries, and kept apart from media_items so a
    -- rescan that drops and re-adds a row keeps its position.
    CREATE TABLE IF NOT EXISTS playback_progress (
      path_key TEXT PRIMARY KEY,
      position REAL    NOT NULL,
      duration REAL    NOT NULL,
      finished INTEGER NOT NULL,
      saved_at INTEGER NOT NULL
    );

    -- Book reader bookmarks and per-book reading settings, keyed the same way
    -- as playback_progress so they follow a book across drive letters and
    -- operating systems. position is chapter index plus fraction through it,
    -- the reader's layout-independent location.
    CREATE TABLE IF NOT EXISTS book_bookmarks (
      id         INTEGER PRIMARY KEY,
      path_key   TEXT    NOT NULL,
      position   REAL    NOT NULL,
      chapter    TEXT    NOT NULL,
      snippet    TEXT    NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS book_bookmarks_path ON book_bookmarks (path_key);

    -- Only the settings a book overrides, as JSON; the rest come from the
    -- global defaults in config.
    CREATE TABLE IF NOT EXISTS book_settings (
      path_key TEXT PRIMARY KEY,
      json     TEXT NOT NULL
    );
  `)

  // One-time cleanup: superseded by the dir_mtimes table
  try { db.prepare("DELETE FROM config WHERE key = 'dirMtimes'").run() } catch { /* table missing */ }

  // Migrations
  try { db.exec('ALTER TABLE media_items ADD COLUMN file_modified INTEGER DEFAULT 0') } catch { /* already exists */ }
  try { db.exec('ALTER TABLE media_items ADD COLUMN tech_info TEXT') } catch { /* already exists */ }
  try { db.exec('ALTER TABLE media_items ADD COLUMN last_opened_at INTEGER DEFAULT NULL') } catch { /* already exists */ }
  try { db.exec('ALTER TABLE media_items ADD COLUMN play_seconds INTEGER NOT NULL DEFAULT 0') } catch { /* already exists */ }

  // One-time backfill: copy any existing play_seconds values out of
  // media_items into game_playtime. INSERT OR IGNORE makes this idempotent —
  // once the row exists in game_playtime we never overwrite from the (now
  // legacy) column. The media_items.play_seconds column is left in place
  // rather than dropped because ALTER TABLE DROP COLUMN is only well-
  // supported in newer SQLite builds and nothing reads it anymore.
  try {
    db.exec(`
      INSERT OR IGNORE INTO game_playtime (file_path, play_seconds)
      SELECT file_path, play_seconds FROM media_items WHERE play_seconds > 0
    `)
  } catch { /* first-run without media_items.play_seconds column — no-op */ }

  return db
}

export function getConfig(key: string): string | null {
  const row = getDb().prepare('SELECT value FROM config WHERE key = ?').get(key) as
    | { value: string }
    | undefined
  return row?.value ?? null
}

export function setConfig(key: string, value: string): void {
  getDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(key, value)
}

export function upsertItem(item: {
  title: string
  year?: number | null
  category: string
  filePath: string
  posterPath?: string | null
  description?: string | null
  genre?: string | null
  platform?: string | null
  executable?: string | null
  fileModified?: number
  /**
   * When true, an incoming null posterPath is treated as "unknown, keep existing"
   * instead of "clear the poster". Set by scanner sites where the source
   * directory's readdir failed and we can't confirm the poster is really gone.
   * Without this flag, a transient readdir hiccup wipes covers off every child
   * row when checkAndUpsert re-fires on a dirty dir.
   */
  keepPosterOnNull?: boolean
}): void {
  const posterSql = item.keepPosterOnNull
    ? 'poster_path = COALESCE(excluded.poster_path, poster_path)'
    : 'poster_path = excluded.poster_path'
  getDb()
    .prepare(
      `INSERT INTO media_items
        (title, year, category, file_path, poster_path, description, genre, platform, executable, file_modified)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(file_path) DO UPDATE SET
         title         = excluded.title,
         year          = excluded.year,
         category      = excluded.category,
         ${posterSql},
         description   = excluded.description,
         genre         = COALESCE(excluded.genre, genre),
         platform      = excluded.platform,
         executable    = excluded.executable,
         file_modified = excluded.file_modified,
         updated_at    = unixepoch()`
    )
    .run(
      item.title,
      item.year ?? null,
      item.category,
      item.filePath,
      item.posterPath ?? null,
      item.description ?? null,
      item.genre ?? null,
      item.platform ?? null,
      item.executable ?? null,
      item.fileModified ?? 0
    )
}

export function updateTechInfo(filePath: string, info: MediaTechInfo): void {
  getDb()
    .prepare('UPDATE media_items SET tech_info = ? WHERE file_path = ?')
    .run(JSON.stringify(info), filePath)
}

export function getTechInfo(filePath: string): MediaTechInfo | null {
  const row = getDb()
    .prepare('SELECT tech_info FROM media_items WHERE file_path = ?')
    .get(filePath) as { tech_info: string | null } | undefined
  if (!row?.tech_info) return null
  try { return JSON.parse(row.tech_info) as MediaTechInfo } catch { return null }
}

export function needsTechInfo(filePath: string): boolean {
  const row = getDb()
    .prepare('SELECT tech_info FROM media_items WHERE file_path = ?')
    .get(filePath) as { tech_info: string | null } | undefined
  return !row?.tech_info
}

/** Batch read duration (seconds) for every cached item in a category. Filepath → seconds. */
export function getDurationsForCategory(category: string): Record<string, number> {
  const rows = getDb()
    .prepare('SELECT file_path, tech_info FROM media_items WHERE category = ? AND tech_info IS NOT NULL')
    .all(category) as { file_path: string; tech_info: string }[]
  const out: Record<string, number> = {}
  for (const r of rows) {
    try {
      const info = JSON.parse(r.tech_info) as MediaTechInfo
      if (info.duration && info.duration > 0) out[r.file_path] = info.duration
    } catch { /* skip bad rows */ }
  }
  return out
}

// NOTE: there is deliberately no clearStoredFileTimes() any more. Zeroing
// media_items.file_modified was how Force Rescan used to force every upsert,
// but file_modified is also migrateRenamedPaths' match key — wiping it meant
// orphans keyed `basename|0` could never match fresh rows keyed
// `basename|<real mtime>`, so a Force Rescan carried across zero state and
// deleteOrphanedEntries then deleted the whole library. Force Rescan now passes
// `force` into scanLibrary, which bypasses the mtime skip for that run without
// destroying the stored mtimes.

export function clearStoredDirTimes(): void {
  getDb().prepare('DELETE FROM dir_mtimes').run()
}

export function getStoredDirTimes(): Map<string, number> {
  const rows = getDb()
    .prepare('SELECT dir_path, mtime FROM dir_mtimes')
    .all() as { dir_path: string; mtime: number }[]
  return new Map(rows.map((r) => [r.dir_path, r.mtime]))
}

export function setStoredDirTimes(map: Map<string, number>): void {
  const db = getDb()
  const insert = db.prepare('INSERT OR REPLACE INTO dir_mtimes (dir_path, mtime) VALUES (?, ?)')
  db.transaction(() => {
    db.prepare('DELETE FROM dir_mtimes').run()
    for (const [p, m] of map) insert.run(p, m)
  })()
}

export function getStoredFileTimes(): Map<string, number> {
  const rows = getDb()
    .prepare('SELECT file_path, file_modified FROM media_items')
    .all() as { file_path: string; file_modified: number }[]
  return new Map(rows.map((r) => [r.file_path, r.file_modified]))
}

/**
 * A path's identity *within the library*, independent of drive root, path
 * separator, and Unicode composition. Both `E:\media\tv\X.mkv` and
 * `/Volumes/VAULT/media/tv/X.mkv` reduce to `/media/tv/X.mkv`.
 *
 * NFC normalization is load-bearing: macOS writes filenames decomposed
 * (`o` + U+0304) while Windows writes them composed (U+014D). Same file, same
 * bytes on disk, different bytes in the string — so without this, every path
 * containing a decomposable character looks like a different file after a swap
 * and gets orphan-deleted.
 *
 * Returns null for paths outside media/ and games/, which can't be identified
 * this way and fall through to the rename heuristics.
 */
function libraryRelKey(p: string): string | null {
  const fwd = p.replace(/\\/g, '/')
  const m = /\/(media|games)\//.exec(fwd)
  if (!m) return null
  return fwd.slice(m.index).normalize('NFC')
}

// Same file renamed or moved on disk → its old DB row is about to become an
// orphan and the new path was just inserted with no last_opened_at / tech_info.
// Match orphans to new rows and carry per-file state across. Run before
// deleteOrphanedEntries so the orphan row is then cleaned up normally.
export function migrateRenamedPaths(foundPaths: Set<string>, storedPaths: Set<string>): Set<string> {
  const db = getDb()
  // Orphans re-identified by library-relative path — exact identity, not a
  // heuristic. Returned so orphan cleanup can drop them without asking the
  // filesystem: the same file was just indexed under a different string, so the
  // old row is a duplicate by construction. See deleteOrphanedEntries.
  const relocated = new Set<string>()
  const orphans = [...storedPaths].filter((p) => !foundPaths.has(p))
  const fresh = [...foundPaths].filter((p) => !storedPaths.has(p))
  if (orphans.length === 0 || fresh.length === 0) return relocated

  const basename = (p: string): string => {
    const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'))
    return i >= 0 ? p.slice(i + 1) : p
  }

  type Row = { file_path: string; file_modified: number; last_opened_at: number | null; tech_info: string | null }
  const orphanRows = db
    .prepare(`SELECT file_path, file_modified, last_opened_at, tech_info FROM media_items WHERE file_path IN (${orphans.map(() => '?').join(',')})`)
    .all(...orphans) as Row[]
  const freshRows = db
    .prepare(`SELECT file_path, file_modified FROM media_items WHERE file_path IN (${fresh.map(() => '?').join(',')})`)
    .all(...fresh) as { file_path: string; file_modified: number }[]

  // Three indices, tried in order of confidence:
  //   rel   — library-relative path. Exact identity, not a heuristic. Catches
  //           the drive-swap case where nothing moved but every path changed.
  //   exact — (basename + mtime) for the common rename.
  //   mtime — alone, when the basename also changed (e.g. batch prefix rename
  //           like "Foo.mkv" → "E01 - Foo.mkv"). Reliable when unique.
  const orphansByRel   = new Map<string, Row[]>()
  const orphansByExact = new Map<string, Row[]>()
  const orphansByMtime = new Map<number, Row[]>()
  for (const r of orphanRows) {
    const relKey = libraryRelKey(r.file_path)
    if (relKey) {
      const relArr = orphansByRel.get(relKey) ?? []
      relArr.push(r)
      orphansByRel.set(relKey, relArr)
    }
    const exactKey = `${basename(r.file_path)}|${r.file_modified}`
    const exactArr = orphansByExact.get(exactKey) ?? []
    exactArr.push(r)
    orphansByExact.set(exactKey, exactArr)
    const mtimeArr = orphansByMtime.get(r.file_modified) ?? []
    mtimeArr.push(r)
    orphansByMtime.set(r.file_modified, mtimeArr)
  }

  const update = db.prepare('UPDATE media_items SET last_opened_at = ?, tech_info = COALESCE(?, tech_info) WHERE file_path = ?')
  // One orphan can only be claimed once, across all three indices.
  const consumed = new Set<string>()
  const unclaimed = (rows: Row[] | undefined): Row[] | undefined =>
    rows?.filter((r) => !consumed.has(r.file_path))

  db.transaction(() => {
    for (const f of freshRows) {
      let matched: Row | undefined

      const relKey = libraryRelKey(f.file_path)
      if (relKey) {
        const relCandidates = unclaimed(orphansByRel.get(relKey))
        if (relCandidates?.length === 1) {
          matched = relCandidates[0]
          relocated.add(matched.file_path)
        }
      }

      if (!matched) {
        const exactKey = `${basename(f.file_path)}|${f.file_modified}`
        const exactCandidates = unclaimed(orphansByExact.get(exactKey))
        if (exactCandidates?.length === 1) {
          matched = exactCandidates[0]
        } else if (!exactCandidates?.length) {
          const mtimeCandidates = unclaimed(orphansByMtime.get(f.file_modified))
          if (mtimeCandidates?.length === 1) matched = mtimeCandidates[0]
        }
      }

      if (!matched) continue
      consumed.add(matched.file_path)
      if (matched.last_opened_at === null && matched.tech_info === null) continue
      update.run(matched.last_opened_at, matched.tech_info, f.file_path)
    }
  })()

  return relocated
}

export function deleteOrphanedEntries(foundPaths: Set<string>, relocated = new Set<string>()): void {
  const all = getDb()
    .prepare('SELECT file_path FROM media_items')
    .all() as { file_path: string }[]
  const candidates = all.map((r) => r.file_path).filter((p) => !foundPaths.has(p))
  if (candidates.length === 0) return

  // Confirm each candidate is really gone from disk before we delete its row.
  // Universal safety net for every scanner branch that failed to add a stored
  // path to _foundPaths — transient readdir empty, category root slow to
  // enumerate, a `continue` without preservation, whatever. Only ENOENT is a
  // confirmed delete; any other stat error (EPERM, EIO, drive hiccup) means
  // we can't be sure, so we bail out entirely rather than risk deleting real
  // rows. Force Rescan still corrects legitimate mass removals — the file
  // being gone from disk is what allows the delete, not any scan flag.
  const confirmed: string[] = []
  for (const p of candidates) {
    // migrateRenamedPaths matched this row to a freshly indexed one by exact
    // library-relative path, and already moved its watch state across. Don't
    // ask the filesystem — the file does still exist, just under the string the
    // fresh row holds, so statSync would "confirm" it and strand a duplicate.
    // That happens whenever the same name has two spellings: a decomposed
    // filename from a macOS readdir against its composed form, or a path under
    // the previous mount point on a platform that still resolves it.
    if (relocated.has(p)) { confirmed.push(p); continue }
    try {
      statSync(p)
      // File exists → scan missed it, keep the row.
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT') {
        confirmed.push(p)
      } else {
        console.warn(`[db] aborting orphan cleanup: statSync ${code} on ${p}`)
        return
      }
    }
  }
  if (confirmed.length === 0) return

  const BATCH = 500
  for (let i = 0; i < confirmed.length; i += BATCH) {
    const batch = confirmed.slice(i, i + BATCH)
    const placeholders = batch.map(() => '?').join(',')
    getDb().prepare(`DELETE FROM media_items WHERE file_path IN (${placeholders})`).run(...batch)
  }
}

export function rerootPaths(oldRoot: string, newRoot: string): void {
  const db = getDb()

  // Normalize to forward slashes and strip any trailing separator so startsWith
  // is reliable. SQL `||` concat couldn't handle Windows↔Mac slash differences.
  const fwd = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '')
  const normOld = fwd(oldRoot)
  const normNew = fwd(newRoot)

  function reroot(p: string | null): string | null {
    if (!p) return null
    const normP = fwd(p)
    if (!normP.startsWith(normOld)) return p
    let result = normNew + normP.slice(normOld.length)
    if (process.platform === 'win32') {
      // Composed form, and only on Windows. macOS hands back decomposed
      // filenames from readdir (`o` + U+0304), so a path stored by a Mac scan
      // does not match the same file's on-disk name here and won't open. NFC is
      // what Windows has on disk — verified against this drive, where all 16
      // decomposed rows resolve once composed.
      //
      // Not applied in the other direction: macOS resolves both forms, so
      // leaving Mac-side paths as readdir produced them avoids asserting
      // anything about exFAT normalization behaviour there.
      result = result.replace(/\//g, '\\').normalize('NFC')
    }
    return result
  }

  // Key on `id`, never on `rowid`. media_items declares `id INTEGER PRIMARY KEY`,
  // which makes `id` an *alias* for the rowid — so SQLite hands back the column
  // from `SELECT rowid, ...` under the name "id", and better-sqlite3's row
  // object has no `rowid` key at all. `row.rowid` was therefore undefined,
  // `WHERE rowid = ?` matched nothing, and this whole function silently updated
  // zero media rows while quietly succeeding.
  //
  // That is the bug behind a coverless library after a drive swap: dir_mtimes,
  // favourites and game_playtime (keyed by path, not rowid) rerooted fine while
  // every file_path and poster_path stayed pointing at the previous machine's
  // mount point. The next scan then found no stored path under the new root,
  // treated the entire library as orphaned, and rebuilt it from disk — which is
  // why a swap churned every row's id and why shelves the smart scan skipped
  // (nothing re-indexed, stale rows still deleted) disappeared outright.
  const mediaRows = db
    .prepare('SELECT id, file_path, poster_path FROM media_items')
    .all() as { id: number; file_path: string; poster_path: string | null }[]
  const updateMedia = db.prepare(
    'UPDATE media_items SET file_path = ?, poster_path = ? WHERE id = ?'
  )

  // Favourites are keyed by absolute album path — must be rerooted too or they
  // become orphans after a drive move.
  const favRows = db
    .prepare('SELECT album_path FROM favourites')
    .all() as { album_path: string }[]
  const updateFav = db.prepare('UPDATE favourites SET album_path = ? WHERE album_path = ?')

  // Smart-scan dir-mtime cache. Done in JS rather than pure SQL because cross-OS
  // swaps (Windows ↔ Mac) flip the path separator, which SQL `LIKE` can't bridge.
  const dirRows = db
    .prepare('SELECT dir_path, mtime FROM dir_mtimes')
    .all() as { dir_path: string; mtime: number }[]
  const deleteDir = db.prepare('DELETE FROM dir_mtimes WHERE dir_path = ?')
  const insertDir = db.prepare('INSERT OR REPLACE INTO dir_mtimes (dir_path, mtime) VALUES (?, ?)')

  // Game playtime is keyed by file_path — same reroot treatment or the JOIN
  // in getItems misses after a drive-letter swap and playtime looks wiped.
  const playtimeRows = db
    .prepare('SELECT file_path, play_seconds FROM game_playtime')
    .all() as { file_path: string; play_seconds: number }[]
  const deletePlaytime = db.prepare('DELETE FROM game_playtime WHERE file_path = ?')
  // MAX, not REPLACE. If a session was ever recorded under an unrerooted path,
  // rerooting it onto an existing row must not overwrite a larger accumulated
  // total with a smaller stray one — that silently destroys hours of playtime.
  const insertPlaytime = db.prepare(`
    INSERT INTO game_playtime (file_path, play_seconds) VALUES (?, ?)
    ON CONFLICT(file_path) DO UPDATE SET play_seconds = MAX(play_seconds, excluded.play_seconds)
  `)

  // file_path and album_path are UNIQUE. A rewrite can therefore collide with a
  // row that already holds the target path — most plausibly the composed and
  // decomposed spellings of one filename both being present after a round trip.
  // Skip just that row instead of letting the exception abort the transaction
  // and leave the entire library unrerooted; the loser is a duplicate of a row
  // that already exists, and the next scan retires it through
  // migrateRenamedPaths → deleteOrphanedEntries with its watch state carried
  // over.
  let collisions = 0
  db.transaction(() => {
    for (const row of mediaRows) {
      const nf = reroot(row.file_path)
      const np = reroot(row.poster_path)
      if (nf !== row.file_path || np !== row.poster_path) {
        try { updateMedia.run(nf, np, row.id) } catch { collisions++ }
      }
    }
    for (const row of favRows) {
      const na = reroot(row.album_path)
      if (na && na !== row.album_path) {
        try { updateFav.run(na, row.album_path) } catch { collisions++ }
      }
    }
    for (const row of dirRows) {
      const nd = reroot(row.dir_path)
      if (nd && nd !== row.dir_path) {
        deleteDir.run(row.dir_path)
        insertDir.run(nd, row.mtime)
      }
    }
    for (const row of playtimeRows) {
      const nf = reroot(row.file_path)
      if (nf && nf !== row.file_path) {
        deletePlaytime.run(row.file_path)
        insertPlaytime.run(nf, row.play_seconds)
      }
    }
  })()

  if (collisions > 0) {
    console.warn(`[db] reroot skipped ${collisions} row(s) whose new path already exists — the next scan will retire the duplicates`)
  }
}

/**
 * One shelf entry per PC game folder. When a game's executable changes, say a
 * game.json added to correct the scanner's first guess, the row for the old
 * exe would otherwise stay forever: orphan cleanup only drops rows whose file
 * is gone, and the old exe is still on disk. Fold each old row's last-opened
 * time and playtime into the current exe's row, then delete it.
 *
 * Returns how many rows were retired. Does nothing unless the current exe's
 * row already exists, so a failed upsert can never cost the old row.
 */
export function retireOtherGameExes(gameDir: string, exePath: string): number {
  const db = getDb()
  const prefix = join(gameDir, sep).toLowerCase()
  const current = db.prepare('SELECT 1 FROM media_items WHERE file_path = ?').get(exePath)
  if (!current) return 0
  const stale = (db
    .prepare("SELECT file_path, last_opened_at FROM media_items WHERE category = 'games' AND platform = 'pc'")
    .all() as { file_path: string; last_opened_at: number | null }[])
    .filter((r) => r.file_path !== exePath && r.file_path.toLowerCase().startsWith(prefix))
  if (stale.length === 0) return 0

  const carryOpened = db.prepare(
    'UPDATE media_items SET last_opened_at = MAX(COALESCE(last_opened_at, 0), ?) WHERE file_path = ?'
  )
  const readPlaytime = db.prepare('SELECT play_seconds FROM game_playtime WHERE file_path = ?')
  // Sessions under different exes were different sessions, so they add up.
  const addPlaytime = db.prepare(`
    INSERT INTO game_playtime (file_path, play_seconds) VALUES (?, ?)
    ON CONFLICT(file_path) DO UPDATE SET play_seconds = play_seconds + excluded.play_seconds
  `)
  const deletePlaytime = db.prepare('DELETE FROM game_playtime WHERE file_path = ?')
  const deleteRow = db.prepare('DELETE FROM media_items WHERE file_path = ?')

  db.transaction(() => {
    for (const row of stale) {
      if (row.last_opened_at !== null) carryOpened.run(row.last_opened_at, exePath)
      const played = readPlaytime.get(row.file_path) as { play_seconds: number } | undefined
      if (played && played.play_seconds > 0) addPlaytime.run(exePath, played.play_seconds)
      deletePlaytime.run(row.file_path)
      deleteRow.run(row.file_path)
    }
  })()
  console.log(`[db] ${gameDir}: replaced ${stale.length} old executable entr${stale.length === 1 ? 'y' : 'ies'} with ${basename(exePath)}`)
  return stale.length
}

export function setLastOpened(filePath: string): void {
  getDb()
    .prepare('UPDATE media_items SET last_opened_at = unixepoch() WHERE file_path = ?')
    .run(filePath)
}

/**
 * Marks a video opened at a given time (unix seconds), never moving it
 * backwards: used for queued videos, from the time mpv reported them playing.
 */
export function markOpenedAt(filePath: string, at: number): void {
  getDb()
    .prepare('UPDATE media_items SET last_opened_at = MAX(COALESCE(last_opened_at, 0), ?) WHERE file_path = ?')
    .run(Math.floor(at), filePath)
}

export interface ProgressRow {
  position: number
  duration: number
  finished: boolean
  savedAt: number
}

/**
 * Records a position unless a newer one is already stored, so reports folded
 * in out of order (the app was closed during a session, say) cannot roll it
 * back.
 */
export function upsertProgress(pathKey: string, p: ProgressRow): void {
  getDb()
    .prepare(
      `INSERT INTO playback_progress (path_key, position, duration, finished, saved_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(path_key) DO UPDATE SET
         position = excluded.position, duration = excluded.duration,
         finished = excluded.finished, saved_at = excluded.saved_at
       WHERE excluded.saved_at >= playback_progress.saved_at`
    )
    .run(pathKey, p.position, p.duration, p.finished ? 1 : 0, p.savedAt)
}

export function deleteProgress(pathKey: string): void {
  getDb().prepare('DELETE FROM playback_progress WHERE path_key = ?').run(pathKey)
}

export interface BookmarkRow {
  id: number
  position: number
  chapter: string
  snippet: string
  createdAt: number
}

export function getBookmarks(pathKey: string): BookmarkRow[] {
  return getDb()
    .prepare(`SELECT id, position, chapter, snippet, created_at AS createdAt
              FROM book_bookmarks WHERE path_key = ? ORDER BY position`)
    .all(pathKey) as BookmarkRow[]
}

export function addBookmark(pathKey: string, b: Omit<BookmarkRow, 'id' | 'createdAt'>): number {
  const r = getDb()
    .prepare('INSERT INTO book_bookmarks (path_key, position, chapter, snippet, created_at) VALUES (?, ?, ?, ?, unixepoch())')
    .run(pathKey, b.position, b.chapter, b.snippet)
  return Number(r.lastInsertRowid)
}

export function removeBookmark(id: number): void {
  getDb().prepare('DELETE FROM book_bookmarks WHERE id = ?').run(id)
}

export function getBookSettings(pathKey: string): string | null {
  const row = getDb().prepare('SELECT json FROM book_settings WHERE path_key = ?').get(pathKey) as { json: string } | undefined
  return row?.json ?? null
}

/** null clears the book's overrides, returning it to the global settings. */
export function setBookSettings(pathKey: string, json: string | null): void {
  if (json === null) getDb().prepare('DELETE FROM book_settings WHERE path_key = ?').run(pathKey)
  else getDb()
    .prepare('INSERT INTO book_settings (path_key, json) VALUES (?, ?) ON CONFLICT(path_key) DO UPDATE SET json = excluded.json')
    .run(pathKey, json)
}

export function getAllProgress(): Map<string, ProgressRow> {
  const rows = getDb()
    .prepare('SELECT path_key, position, duration, finished, saved_at FROM playback_progress')
    .all() as { path_key: string; position: number; duration: number; finished: number; saved_at: number }[]
  return new Map(rows.map((r) => [r.path_key, {
    position: r.position, duration: r.duration, finished: r.finished === 1, savedAt: r.saved_at
  }]))
}

export function addPlaySeconds(filePath: string, seconds: number): void {
  if (seconds <= 0) return
  // UPSERT into game_playtime — writes to a table decoupled from media_items
  // so orphan cleanup of the media row never loses accumulated playtime.
  getDb()
    .prepare(`
      INSERT INTO game_playtime (file_path, play_seconds) VALUES (?, ?)
      ON CONFLICT(file_path) DO UPDATE SET play_seconds = play_seconds + excluded.play_seconds
    `)
    .run(filePath, Math.floor(seconds))
}

/** Finished games by gameKey, each with the date it carries (unix seconds, or null). */
export function getFinishedGames(): Map<string, number | null> {
  const rows = getDb().prepare('SELECT game_key AS key, finished_at AS at FROM finished_games').all() as { key: string; at: number | null }[]
  return new Map(rows.map((r) => [r.key, r.at]))
}

/**
 * Marks a game finished, dated by when it was last played: for a game just
 * beaten that is today, and one beaten long ago doesn't claim to be.
 */
export function setGameFinished(key: string, filePath: string, finished: boolean): void {
  if (!finished) {
    getDb().prepare('DELETE FROM finished_games WHERE game_key = ?').run(key)
    return
  }
  getDb()
    .prepare(`INSERT OR IGNORE INTO finished_games (game_key, finished_at)
              VALUES (?, (SELECT last_opened_at FROM media_items WHERE file_path = ?))`)
    .run(key, filePath)
}

// Manual mark/unmark for episodes that were watched outside the app or whose
// row was reset by a rename. `watched=false` clears the timestamp entirely so
// the row matches a never-opened item.
export function setWatched(filePath: string, watched: boolean): void {
  if (watched) {
    setLastOpened(filePath)
  } else {
    getDb()
      .prepare('UPDATE media_items SET last_opened_at = NULL WHERE file_path = ?')
      .run(filePath)
  }
}

export function setGenre(filePath: string, genre: string | null): void {
  getDb()
    .prepare('UPDATE media_items SET genre = ? WHERE file_path = ?')
    .run(genre, filePath)
}

export function getItems(category: string): object[] {
  return getDb()
    .prepare(
      `SELECT m.id, m.title, m.year, m.category, m.file_path as filePath,
              m.poster_path as posterPath, m.description, m.genre, m.platform, m.executable,
              m.last_opened_at as lastOpenedAt, COALESCE(gp.play_seconds, 0) as playSeconds
       FROM media_items m
       LEFT JOIN game_playtime gp ON gp.file_path = m.file_path
       WHERE m.category = ? ORDER BY m.title ASC`
    )
    .all(category)
}

export function getItem(id: number): object | null {
  return (
    (getDb()
      .prepare(
        `SELECT m.id, m.title, m.year, m.category, m.file_path as filePath,
                m.poster_path as posterPath, m.description, m.genre, m.platform, m.executable,
                m.last_opened_at as lastOpenedAt, COALESCE(gp.play_seconds, 0) as playSeconds
         FROM media_items m
         LEFT JOIN game_playtime gp ON gp.file_path = m.file_path
         WHERE m.id = ?`
      )
      .get(id) as object | undefined) ?? null
  )
}

/**
 * Extras are linked to their parent by title alone: scanExtrasFolder stores the
 * parent's title in the `genre` column and this reads it back. That key carries
 * no category, so a movie and a series sharing a title (e.g. "The Gentlemen")
 * each pulled in the other's extras — the series page listed featurettes that
 * physically live under media/movies/.
 *
 * `parentCategory` narrows the result to extras that actually sit under
 * media/<parentCategory>/, which is the real parent relationship. Optional, so
 * existing callers that omit it keep the old (unscoped) behaviour.
 *
 * Filtered in JS rather than SQL because stored paths use the host's separator —
 * backslash on Windows, forward slash on macOS — and matching both inside a LIKE
 * is needlessly fragile. These result sets are a handful of rows.
 *
 * Known limit: two movies sharing a title still collide, since they share a
 * category. Fixing that needs a real parent key (schema migration + rescan).
 */
export function getExtras(seriesTitle: string, parentCategory?: string): object[] {
  const rows = getDb()
    .prepare(
      `SELECT m.id, m.title, m.year, m.category, m.file_path as filePath,
              m.poster_path as posterPath, m.description, m.genre, m.platform, m.executable,
              m.last_opened_at as lastOpenedAt, COALESCE(gp.play_seconds, 0) as playSeconds
       FROM media_items m
       LEFT JOIN game_playtime gp ON gp.file_path = m.file_path
       WHERE m.category = 'extras' AND m.genre = ? ORDER BY m.title ASC`
    )
    .all(seriesTitle) as { filePath: string }[]

  if (!parentCategory) return rows
  const needle = `/media/${parentCategory.toLowerCase()}/`
  return rows.filter((r) => r.filePath.replace(/\\/g, '/').toLowerCase().includes(needle))
}

export function getFavourites(): string[] {
  return (getDb().prepare('SELECT album_path FROM favourites').all() as { album_path: string }[])
    .map((r) => r.album_path)
}

export function setFavourite(albumPath: string, isFav: boolean): void {
  if (isFav) {
    getDb().prepare('INSERT OR IGNORE INTO favourites (album_path) VALUES (?)').run(albumPath)
  } else {
    getDb().prepare('DELETE FROM favourites WHERE album_path = ?').run(albumPath)
  }
}

export interface WatchRow { seriesKey: string; addedAt: number; checkedAt: number | null }

export function getWatchlist(): WatchRow[] {
  return getDb()
    .prepare('SELECT series_key AS seriesKey, added_at AS addedAt, checked_at AS checkedAt FROM watchlist')
    .all() as WatchRow[]
}

export function setWatching(seriesKey: string, watching: boolean): void {
  if (watching) {
    getDb().prepare('INSERT OR IGNORE INTO watchlist (series_key, added_at) VALUES (?, unixepoch())').run(seriesKey)
  } else {
    getDb().prepare('DELETE FROM watchlist WHERE series_key = ?').run(seriesKey)
  }
}

export function markWatchChecked(seriesKey: string): void {
  getDb().prepare('UPDATE watchlist SET checked_at = unixepoch() WHERE series_key = ?').run(seriesKey)
}

export interface SeriesMetaRow {
  muId: string; muTitle: string; status: string; ongoing: boolean | null; latest: number | null; fetchedAt: number
}

export function getSeriesMeta(seriesKey: string): SeriesMetaRow | null {
  const r = getDb()
    .prepare('SELECT mu_id, mu_title, status, ongoing, latest, fetched_at FROM series_meta WHERE series_key = ?')
    .get(seriesKey) as { mu_id: string; mu_title: string; status: string; ongoing: number | null; latest: number | null; fetched_at: number } | undefined
  if (!r) return null
  return {
    muId: r.mu_id, muTitle: r.mu_title, status: r.status,
    ongoing: r.ongoing == null ? null : r.ongoing === 1, latest: r.latest, fetchedAt: r.fetched_at
  }
}

export function setSeriesMeta(seriesKey: string, m: SeriesMetaRow): void {
  getDb().prepare(
    `INSERT INTO series_meta (series_key, mu_id, mu_title, status, ongoing, latest, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(series_key) DO UPDATE SET mu_id = excluded.mu_id, mu_title = excluded.mu_title,
       status = excluded.status, ongoing = excluded.ongoing, latest = excluded.latest, fetched_at = excluded.fetched_at`
  ).run(seriesKey, m.muId, m.muTitle, m.status, m.ongoing == null ? null : m.ongoing ? 1 : 0, m.latest, m.fetchedAt)
}

export interface LibraryStats {
  counts: Record<string, number>
  seriesCounts: Record<string, number>
  platforms: { platform: string; count: number }[]
  recentlyOpened: { title: string; category: string; filePath: string; lastOpenedAt: number }[]
  /** Games sorted by playtime, descending. Empty rows (play_seconds = 0) are excluded. */
  gamesPlaytime: { title: string; platform: string | null; playSeconds: number }[]
  /** Sum of play_seconds across all game rows. */
  gamesPlaytimeTotal: number
  total: number
  /** Number of extras attributed to each parent category. Derived from file_path prefix. */
  extrasByParent: Record<string, number>
  /** Bytes of extras attributed to each parent category. Null if storageStats hasn't been computed. */
  extrasBytesByParent: Record<string, number> | null
  storage: {
    total: number
    byCategory: Record<string, number>
    musicTrackCount: number
    mangaSeriesCount: number
    computedAt: number
    /** Optional per-parent extras bytes, when scanner has populated it. */
    extrasBytesByParent?: Record<string, number>
  } | null
}

export function getStats(): LibraryStats {
  const db = getDb()

  const countRows = db
    .prepare('SELECT category, COUNT(*) as count FROM media_items GROUP BY category')
    .all() as { category: string; count: number }[]
  const counts: Record<string, number> = {}
  for (const r of countRows) counts[r.category] = r.count

  // TV and anime: COUNT(DISTINCT title) works because all episodes share the show's title
  const seriesRows = db
    .prepare("SELECT category, COUNT(DISTINCT title) as count FROM media_items WHERE category IN ('tv', 'anime') GROUP BY category")
    .all() as { category: string; count: number }[]
  const seriesCounts: Record<string, number> = {}
  for (const r of seriesRows) seriesCounts[r.category] = r.count

  // Manga / Comics: each chapter has its own title, so we count distinct parent directories in JS
  for (const cat of ['manga', 'comics'] as const) {
    const paths = db
      .prepare("SELECT file_path FROM media_items WHERE category = ?")
      .all(cat) as { file_path: string }[]
    if (paths.length > 0) {
      seriesCounts[cat] = new Set(paths.map((r) => dirname(r.file_path))).size
    }
  }

  const platforms = db
    .prepare("SELECT platform, COUNT(*) as count FROM media_items WHERE category = 'games' AND platform IS NOT NULL GROUP BY platform ORDER BY count DESC")
    .all() as { platform: string; count: number }[]

  // Recently opened: fetch a larger window and deduplicate in JS so manga chapters
  // collapse to their series name (TV/anime already share a title, so SQL GROUP BY
  // works for them, but manga chapter titles are unique per file).
  const allRecent = db
    .prepare("SELECT title, category, file_path as filePath, last_opened_at as lastOpenedAt FROM media_items WHERE last_opened_at IS NOT NULL AND category != 'extras' ORDER BY last_opened_at DESC LIMIT 200")
    .all() as { title: string; category: string; filePath: string; lastOpenedAt: number }[]

  const seen = new Map<string, { title: string; category: string; filePath: string; lastOpenedAt: number }>()
  for (const row of allRecent) {
    const key = row.category === 'manga'
      ? `manga:${dirname(row.filePath)}`
      : `${row.category}:${row.title}`
    if (!seen.has(key)) {
      seen.set(key, {
        ...row,
        title: row.category === 'manga' ? basename(dirname(row.filePath)) : row.title
      })
    }
  }
  const recentlyOpened = [...seen.values()].slice(0, 8)

  const totalRow = db.prepare('SELECT COUNT(*) as total FROM media_items').get() as { total: number }

  let storage: LibraryStats['storage'] = null
  const storageJson = getConfig('storageStats')
  if (storageJson) {
    try { storage = JSON.parse(storageJson) as LibraryStats['storage'] } catch { /* corrupt — leave null */ }
  }

  // Compute extras-per-parent from file_path prefix
  const extrasRows = db
    .prepare("SELECT file_path FROM media_items WHERE category = 'extras'")
    .all() as { file_path: string }[]
  const extrasByParent: Record<string, number> = {}
  for (const r of extrasRows) {
    const parent = parentCategoryFromPath(r.file_path)
    if (parent) extrasByParent[parent] = (extrasByParent[parent] ?? 0) + 1
  }

  const gamesPlaytime = db
    .prepare(`
      SELECT m.title, m.platform, gp.play_seconds as playSeconds
      FROM media_items m
      JOIN game_playtime gp ON gp.file_path = m.file_path
      WHERE m.category = 'games' AND gp.play_seconds > 0
      ORDER BY gp.play_seconds DESC
    `)
    .all() as { title: string; platform: string | null; playSeconds: number }[]
  const gamesPlaytimeTotal = gamesPlaytime.reduce((sum, g) => sum + g.playSeconds, 0)

  return {
    counts, seriesCounts, platforms, recentlyOpened, total: totalRow.total,
    gamesPlaytime, gamesPlaytimeTotal,
    extrasByParent,
    extrasBytesByParent: storage?.extrasBytesByParent ?? null,
    storage
  }
}

/** Extract the parent category from an extras file path. Looks for /media/<cat>/ in the path. */
function parentCategoryFromPath(filePath: string): string | null {
  const norm = filePath.replace(/\\/g, '/').toLowerCase()
  const m = norm.match(/\/media\/(movies|tv|anime)\//)
  return m ? m[1] : null
}

export function getDbPath(): string {
  return join(getDbDir(), 'library.db')
}

export function closeDb(): void {
  if (db) {
    db.close()
    db = null
  }
}

// --- Artwork -----------------------------------------------------------------
// The artwork cache itself lives in cache.db (cacheDb.ts). What is left here
// is the library side: which artwork the library still needs, and the one-time
// move of the legacy thumbnails table out of library.db.

export interface LegacyThumb {
  sourcePath: string
  mtime: number
  width: number
  data: Buffer
}

/** Artwork still cached inside library.db by builds before cache.db. */
export function readLegacyThumbnails(): LegacyThumb[] {
  const rows = getDb()
    .prepare('SELECT source_path, source_mtime, width, data FROM thumbnails')
    .all() as { source_path: string; source_mtime: number; width: number; data: Buffer }[]
  return rows.map((r) => ({ sourcePath: r.source_path, mtime: r.source_mtime, width: r.width, data: r.data }))
}

/**
 * Empties the legacy thumbnails table and compacts library.db, which is
 * otherwise left at its high-water mark: SQLite reuses freed pages but never
 * shrinks the file. Also switches the library to incremental auto-vacuum,
 * which only takes effect through a VACUUM, so later deletions can be
 * reclaimed without another full rewrite.
 *
 * Call only after the rows are safely in cache.db. VACUUM rewrites the file
 * through a temporary copy, so an interruption leaves the original intact.
 */
export function dropLegacyThumbnailsAndCompact(): { bytesBefore: number; bytesAfter: number } {
  const db = getDb()
  const size = (): number => {
    const pageSize = db.pragma('page_size', { simple: true }) as number
    const pages = db.pragma('page_count', { simple: true }) as number
    return pageSize * pages
  }
  const bytesBefore = size()
  db.prepare('DELETE FROM thumbnails').run()
  db.pragma('auto_vacuum = INCREMENTAL')
  db.exec('VACUUM')
  // In WAL mode the compacted pages sit in the WAL until a checkpoint, and
  // library.db keeps its old size on disk until then. Checkpoint now so the
  // file actually shrinks, and truncate the WAL the rewrite filled.
  db.pragma('wal_checkpoint(TRUNCATE)')
  return { bytesBefore, bytesAfter: size() }
}

/**
 * Every TV and anime episode, whose rows show a still grabbed from the video
 * and cached under the video's own path, in library order so a background
 * fill completes one show at a time. Also what keeps those stills through
 * pruning.
 */
export function getEpisodePaths(): string[] {
  const rows = getDb()
    .prepare("SELECT file_path FROM media_items WHERE category IN ('tv', 'anime') ORDER BY title, file_path")
    .all() as { file_path: string }[]
  return rows.map((r) => r.file_path)
}

/**
 * Every distinct poster path in the library with its category, for thumbnail
 * pre-generation. The category matters because surfaces display art at very
 * different sizes, so they warm at different widths.
 */
export function getAllPosterPaths(): { path: string; category: string }[] {
  const rows = getDb()
    .prepare(
      "SELECT DISTINCT poster_path, category FROM media_items WHERE poster_path IS NOT NULL AND poster_path <> ''"
    )
    .all() as { poster_path: string; category: string }[]
  return rows.map((r) => ({ path: r.poster_path, category: r.category }))
}
