// Type declarations for the API exposed by the preload script via contextBridge

// Vault Pad's controllers, as main/padProtocol.ts describes them
interface VaultPadInfo { id: number; name: string; type: number; vendor: number; product: number; labels: [number, number, number, number] }
interface VaultPadState { id: number; buttons: number; sticks: [number, number, number, number]; triggers: [number, number] }
interface VaultPadSnapshot { running: boolean; sdl: string | null; pads: { info: VaultPadInfo; state: VaultPadState }[] }
type VaultPadEvent =
  | { e: 'hello'; protocol: number; sdl: string }
  | { e: 'add'; pad: VaultPadInfo }
  | { e: 'del'; id: number }
  | { e: 's'; state: VaultPadState }
  | { e: 'stopped' }

// Vault Pad's controller add-on, as main/padAddon.ts describes it
/** main/padProtocol.ts TrackpadSettings */
interface TrackpadSettings { mouse: boolean; haptics: 0 | 1 | 2 | 3; speed: number }
interface PadAddonStatus { on: boolean; files: string[]; problems: string[]; warnings: string[] }
interface PadAddonEntry { kind: 'game' | 'emulator'; key: string; label: string; status: PadAddonStatus; installed: boolean }
type PadAddonReply<T> = ({ ok: true } & T) | { ok: false; error: string }

// MediaCard is used by MediaGrid — a display-ready subset of MediaItem
interface MediaCard {
  id: number
  title: string
  year?: number | null
  posterPath?: string | null
  filePath?: string
  platform?: string | null
  genre?: string | null
  subtitle?: string
  playSeconds?: number
  /** Every entry gone through: shows the "Series complete" ribbon. */
  complete?: boolean
  /** A game the user marked finished, and when (unix seconds; null when unknown). */
  finished?: boolean
  finishedAt?: number | null
}

interface GameFinished { finished: boolean; finishedAt: number | null }

/** What MangaUpdates said about a series when last checked (see mangaUpdates.ts). */
interface SeriesReleaseInfo {
  muId: string
  muTitle: string
  status: string
  /** Running or on hiatus; null when unknown. */
  ongoing: boolean | null
  /** Latest logged chapter; can lag behind for series with official releases. */
  latest: number | null
  fetchedAt: number
}

interface LibraryConfig {
  label: string | null        // volume label stored in DB, e.g. "VAULT"
  resolvedPath: string | null // actual path resolved at runtime, e.g. "E:\" or null if not found
}

interface StorageTransferProgress {
  phase: 'starting' | 'copying' | 'verifying' | 'deleting' | 'done' | 'error' | 'skipped'
  itemIndex: number
  itemTotal: number
  itemName?: string
  bytesDone?: number
  bytesTotal?: number
  message?: string
}

interface StorageTransferRequest {
  action: 'copy' | 'move' | 'delete'
  items: { side: 'vault' | 'cold'; relPath: string }[]
  destSide?: 'vault' | 'cold'
  conflictPolicy: 'skip' | 'replace'
}

interface StorageTransferResult {
  success: boolean
  errors: { relPath: string; error: string }[]
  skipped: number
}

interface DownloadProgress {
  index: number
  total: number
  url: string
  status: 'downloading' | 'converting' | 'done' | 'error'
  percent: number
  error?: string
  errorKind?: 'age-restricted' | 'bot-check' | 'unavailable' | 'other'
}

interface YouTubeCookieStatus {
  exists: boolean
  path: string
  expiresAt: number | null
  daysRemaining: number | null
  refreshedAt: number | null
}

interface WatchOrderData {
  sectionOrder: string[]
  itemOrder: Record<string, string[]>
}

/** A music playlist (a folder under media/music), as the download picker lists it. */
interface MusicPlaylistInfo {
  name: string
  trackCount: number
  /** The number the next track added to it gets. */
  nextNumber: number
}

interface KeyboardBinding {
  action: string
  label: string
  context: 'mpv' | 'music'
  key: string
}

interface ControllerBinding {
  action: string
  label: string
  command: string
  button: string
  isLua: boolean
}

interface AudioTrack {
  lang: string
  codec: string
  channels: number
}

interface MediaTechInfo {
  duration: number
  fileSize: number
  videoCodec: string
  width: number
  height: number
  audioTracks: AudioTrack[]
  subtitleTracks: { lang: string }[]
}

interface UpNextEntry {
  filePath: string
  title: string
  /** Where to start it: a resume point, or omitted for the beginning. */
  startSeconds?: number
}

interface Bookmark {
  id: number
  /** Chapter index plus fraction through it. */
  position: number
  chapter: string
  snippet: string
  createdAt: number
}

interface VideoProgress {
  position: number
  duration: number
  finished: boolean
  savedAt: number
}

interface MediaItem {
  id: number
  title: string
  year: number | null
  category: string
  filePath: string
  posterPath: string | null
  description: string | null
  genre: string | null
  platform: string | null
  executable: string | null
  lastOpenedAt: number | null
  playSeconds: number
}

interface GpuInfo {
  name: string
  vramMB: number
  dedicated: boolean
}

interface SystemInfo {
  platform: string
  ramGB: number
  cpuModel: string
  cpuCores: number
  /** null = unknown (macOS, or a Windows build too old to report the flag). */
  cpuFeatures: { avx: boolean | null; avx2: boolean | null }
  gpus: GpuInfo[]
}

/** A PC game's minimum specs from the "requirements" block of its game.json. */
interface GameRequirements {
  source: string | null
  checked: string | null
  cpu: string | null
  cpuThreads: number | null
  avx2: boolean
  ramGB: number | null
  gpu: string | null
  /** 0 = integrated graphics are enough. */
  vramGB: number | null
}

interface StorageStats {
  total: number
  byCategory: Record<string, number>
  musicTrackCount: number
  mangaSeriesCount: number
  computedAt: number
  extrasBytesByParent?: Record<string, number>
}

interface LibraryStats {
  counts: Record<string, number>
  seriesCounts: Record<string, number>
  platforms: { platform: string; count: number }[]
  recentlyOpened: { title: string; category: string; filePath: string; lastOpenedAt: number }[]
  gamesPlaytime: { title: string; platform: string | null; playSeconds: number }[]
  gamesPlaytimeTotal: number
  total: number
  extrasByParent: Record<string, number>
  extrasBytesByParent: Record<string, number> | null
  storage: StorageStats | null
}

interface HomeEntryRef {
  id: number
  filePath: string
  title: string
  /** The scanner's "S01E05 · Title" for an episode; how a show's page names it. */
  description: string | null
  progress: VideoProgress | null
}

/** A film or series in progress, for the Home page. */
interface HomeEntry {
  category: string
  /** The film's title, or the series a chapter or episode belongs to. */
  series: string
  year: number | null
  posterPath: string | null
  /** Episodes or chapters in the series; 1 for a film. */
  entryCount: number
  /** Of those, how many have been gone through. */
  doneCount: number
  /** The entry touched most recently. */
  current: HomeEntryRef
  /** The entry after it, when `current` has been finished. */
  next: HomeEntryRef | null
  /** Unix seconds of the last activity in the series. */
  activityAt: number
}

interface HomeGame {
  title: string
  platform: string | null
  filePath: string
  posterPath: string | null
  playSeconds: number
  lastOpenedAt: number | null
}

interface HomeData {
  entries: HomeEntry[]
  games: HomeGame[]
}

interface AppInfo {
  version: string
  runtime: { electron: string; node: string; chrome: string }
  memoryMB: number
  dbSize: number
  tools: { ffprobe: boolean; ytdlp: boolean }
  driveInfo: { freeBytes: number; totalBytes: number } | null
}

interface Window {
  api: {
    window: {
      minimize: () => Promise<void>
      maximize: () => Promise<void>
      close: () => Promise<void>
    }
    library: {
      getConfig: () => Promise<LibraryConfig>
      setLabel: (label: string) => Promise<void>
      findDrive: (label: string) => Promise<string | null>
      scan: () => Promise<{ count: number }>
      forceScan: () => Promise<{ count: number }>
      getStats: () => Promise<LibraryStats>
      getHome: () => Promise<HomeData>
      getItems: (category: string) => Promise<MediaItem[]>
      /** Marks a game finished or not, and returns how it stands now. */
      setGameFinished: (filePath: string, finished: boolean) => Promise<GameFinished>
      getItem: (id: number) => Promise<MediaItem | null>
      readImage: (filePath: string) => Promise<string | null>
      getExtras: (seriesTitle: string, parentCategory?: string) => Promise<MediaItem[]>
      getAlbumTracks: (firstTrackPath: string) => Promise<{ path: string; title: string; artist?: string; trackNumber: number; duration: number; artPath: string | null }[]>
      /** Whether the playlist has a saved drag order that differs from file-name order. */
      hasCustomTrackOrder: (firstTrackPath: string) => Promise<boolean>
      /** Saves a playlist's track order (file names), or clears it with null. Returns the order now in effect. */
      setTrackOrder: (firstTrackPath: string, names: string[] | null) => Promise<{ order: string[]; custom: boolean }>
      getTechInfo:     (filePath: string) => Promise<MediaTechInfo | null>
      getDurations:    (category: string) => Promise<Record<string, number>>
      getEpubInfo:     (filePath: string) => Promise<{ title: string; author: string; chapters: { id: string; title: string; href: string }[]; coverDataUrl: string | null }>
      readEpubChapter: (filePath: string, chapterHref: string) => Promise<string>
      getWatchOrder: (seriesTitle: string, category: string) => Promise<WatchOrderData | null>
      getWatchGuide: (seriesTitle: string, category: string) => Promise<string[] | null>
      markOpened: (filePath: string) => Promise<void>
      setWatched: (filePath: string, watched: boolean) => Promise<void>
      setGenre: (filePath: string, genre: string | null) => Promise<void>
      getMusicPlaylists: () => Promise<MusicPlaylistInfo[]>
      downloadYouTube: (args: { urls: { url: string; title: string; artist?: string }[]; playlist: string; artist?: string }) => Promise<{ success: boolean }>
      downloadYouTubePlaylist: (args: { url: string; playlist: string; artist?: string }) => Promise<{ success: boolean }>
      onDownloadProgress: (cb: (progress: DownloadProgress) => void) => () => void
    }
    playlist: {
      getFavourites: () => Promise<string[]>
      setFavourite: (albumPath: string, isFav: boolean) => Promise<void>
    }
    controller: {
      getBindings: () => Promise<ControllerBinding[]>
      setBindings: (bindings: ControllerBinding[]) => Promise<void>
      resetBindings: () => Promise<ControllerBinding[]>
    }
    keyboard: {
      getBindings: () => Promise<KeyboardBinding[]>
      setBindings: (bindings: KeyboardBinding[]) => Promise<void>
      resetBindings: () => Promise<KeyboardBinding[]>
    }
    playback: {
      openFile:     (filePath: string) => Promise<void>
      /** startSeconds resumes partway. */
      /**
       * upNext: the videos that follow, played on in the same mpv window
       * (Next Episode button; automatically when autoplay is on). title
       * names this video for that button's "up next" line.
       */
      openVideo:    (filePath: string, category?: string, startSeconds?: number, upNext?: UpNextEntry[], title?: string) => Promise<void>
      /** Where each of these videos was left off, for those played since positions were recorded. */
      getProgress:  (filePaths: string[]) => Promise<Record<string, VideoProgress>>
      /** Forgets a video's position. */
      clearProgress: (filePath: string) => Promise<void>
      /**
       * Records where a comic, manga chapter or book was left, from the app's own
       * readers. Pages: position = page index, total = page count. Books:
       * position = chapter index + fraction scrolled, total = chapter count.
       */
      saveReadingProgress: (filePath: string, position: number, total: number, finished: boolean) => Promise<void>
      /** Fires shortly after mpv records a position, while a video plays and when it closes. */
      onProgressChanged: (cb: () => void) => () => void
      openAudio:    (filePath: string) => Promise<void>
      launchGame:   (gamePath: string, platform: string) => Promise<void>
      onMusicPause: (cb: () => void) => () => void
      onPlaytimeUpdate: (cb: (p: { filePath: string; secondsAdded: number }) => void) => () => void
    }
    sync: {
      getBackupLabel: () => Promise<string | null>
      setBackupLabel: (label: string) => Promise<void>
      findDrive: (label: string) => Promise<string | null>
    }
    storage: {
      getDrives: () => Promise<{
        vault: { label: string | null; path: string; freeBytes: number; totalBytes: number } | null
        cold:  { label: string | null; path: string; freeBytes: number; totalBytes: number } | null
        coldConfigured: boolean
        rsyncAvailable: boolean
      }>
      listFolder: (side: 'vault' | 'cold', relPath: string) => Promise<{
        root: string
        mediaRoot: string
        relPath: string
        folders: { name: string; relPath: string; size: number }[]
      } | null>
      checkConflicts: (items: { side: 'vault' | 'cold'; relPath: string }[], destSide: 'vault' | 'cold') =>
        Promise<{ relPath: string; exists: boolean }[]>
      runTransfer: (req: StorageTransferRequest) => Promise<StorageTransferResult>
      getFolderSize: (side: 'vault' | 'cold', relPath: string) => Promise<{ bytes: number } | null>
      syncNewItems: () => Promise<{ success: boolean; copied: number; skipped: number; message?: string }>
      onProgress: (cb: (p: StorageTransferProgress) => void) => () => void
    }
    settings: {
      get: (key: string, fallback: string) => Promise<string>
      set: (key: string, value: string) => Promise<void>
      setSync: (key: string, value: string) => void
    }
    youtube: {
      getPlaylists: () => Promise<string[]>
      /** Cover image path per playlist folder, or null where no cover file exists. */
      getPlaylistCovers: () => Promise<Record<string, string | null>>
      downloadVideo: (args: { urls: { url: string; title: string }[]; playlistName: string | null }) => Promise<{ success: boolean }>
      getCookieStatus: () => Promise<YouTubeCookieStatus>
      refreshCookies:  () => Promise<YouTubeCookieStatus>
    }
    manga: {
      openCbz: (filePath: string) => Promise<string[]>
      closeCbz: () => Promise<void>
    }
    books: {
      getBookmarks:   (filePath: string) => Promise<Bookmark[]>
      /** Returns the new bookmark's id, or null if the position was invalid. */
      addBookmark:    (filePath: string, b: { position: number; chapter: string; snippet: string }) => Promise<number | null>
      removeBookmark: (id: number) => Promise<void>
      /** The book's setting overrides as JSON, or null when it uses the defaults. */
      getSettings:    (filePath: string) => Promise<string | null>
      setSettings:    (filePath: string, json: string | null) => Promise<void>
    }
    watchlist: {
      /** Watched series among `folders`, by folder; unwatched ones are absent. Times are unix seconds. */
      get:     (folders: string[]) => Promise<Record<string, { addedAt: number; checkedAt: number | null }>>
      set:     (folder: string, watching: boolean) => Promise<void>
      /** Records that the series was just checked for new chapters. */
      checked: (folder: string) => Promise<void>
      /** MangaUpdates release info as last fetched, by folder; never-checked ones are absent. */
      getMeta: (folders: string[]) => Promise<Record<string, SeriesReleaseInfo>>
      /** Looks one series up on MangaUpdates now (and marks it checked if watched). */
      checkOnline: (folder: string) => Promise<{ ok: true; meta: SeriesReleaseInfo } | { ok: false; error: string }>
    }
    system: {
      getInfo:    () => Promise<SystemInfo>
      getAppInfo: () => Promise<AppInfo>
      /** null when the game has no requirements block (or isn't a PC game). */
      getGameRequirements: (exePath: string) => Promise<GameRequirements | null>
    }
    /** Vault Pad, the controller helper (main/vaultPad.ts; shapes in main/padProtocol.ts) */
    pad: {
      snapshot: () => Promise<VaultPadSnapshot>
      onEvent: (cb: (ev: VaultPadEvent) => void) => () => void
      /** the trackpad mouse (Valve controllers): haptics 0 off..3 high, cursor speed in percent */
      getTrackpad: () => Promise<TrackpadSettings>
      setTrackpad: (settings: TrackpadSettings) => Promise<TrackpadSettings>
    }
    /** Vault Pad's controller add-on (main/padAddonHost.ts); Windows only ({ ok: false, error: 'unsupported' } elsewhere) */
    padAddon: {
      gameStatus:  (exe: string) => Promise<PadAddonReply<{ status: PadAddonStatus }>>
      setGame:     (exe: string, on: boolean) => Promise<PadAddonReply<{ status: PadAddonStatus; kept: { file: string; why: string }[] }>>
      setEmulator: (name: string, on: boolean) => Promise<PadAddonReply<{ status: PadAddonStatus; kept: { file: string; why: string }[] }>>
      list:        () => Promise<PadAddonReply<{ entries: PadAddonEntry[] }>>
      removeAll:   () => Promise<PadAddonReply<{ removed: string[]; kept: { file: string; why: string }[] }>>
    }
    controls: {
      get: (filePath: string, platform: string) => Promise<PadAddonReply<{ available: boolean; map: Record<string, string>; actions: { contexts: { name: string; actions: Record<string, string[]> }[] } | null }>>
      set: (filePath: string, map: Record<string, string>) => Promise<PadAddonReply<{ map: Record<string, string> }>>
    }
    platform: NodeJS.Platform
  }
}
