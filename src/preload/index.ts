import { contextBridge, ipcRenderer } from 'electron'
import type { VideoProgress } from '../main/playbackProgress'

// Expose a typed API to the renderer via window.api
contextBridge.exposeInMainWorld('api', {
  // Window controls
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximize: () => ipcRenderer.invoke('window:maximize'),
    close: () => ipcRenderer.invoke('window:close')
  },

  // Library
  library: {
    getConfig: () => ipcRenderer.invoke('library:getConfig'),
    setLabel: (label: string) => ipcRenderer.invoke('library:setLabel', label),
    findDrive: (label: string) => ipcRenderer.invoke('library:findDrive', label),
    scan: () => ipcRenderer.invoke('library:scan'),
    forceScan: () => ipcRenderer.invoke('library:forceScan'),
    getAlbumTracks: (firstTrackPath: string) => ipcRenderer.invoke('library:getAlbumTracks', firstTrackPath),
    hasCustomTrackOrder: (firstTrackPath: string) => ipcRenderer.invoke('library:hasCustomTrackOrder', firstTrackPath),
    setTrackOrder: (firstTrackPath: string, names: string[] | null) => ipcRenderer.invoke('library:setTrackOrder', firstTrackPath, names),
    getStats: () => ipcRenderer.invoke('library:getStats'),
    getHome: () => ipcRenderer.invoke('library:getHome'),
    getItems: (category: string) => ipcRenderer.invoke('library:getItems', category),
    setGameFinished: (filePath: string, finished: boolean) => ipcRenderer.invoke('library:setGameFinished', filePath, finished),
    getItem: (id: number) => ipcRenderer.invoke('library:getItem', id),
    readImage: (filePath: string) => ipcRenderer.invoke('library:readImage', filePath),
    getExtras: (seriesTitle: string, parentCategory?: string) => ipcRenderer.invoke('library:getExtras', seriesTitle, parentCategory),
    getTechInfo:     (filePath: string) => ipcRenderer.invoke('library:getTechInfo', filePath),
    getDurations:    (category: string) => ipcRenderer.invoke('library:getDurations', category),
    getEpubInfo:     (filePath: string) => ipcRenderer.invoke('library:getEpubInfo', filePath),
    readEpubChapter: (filePath: string, chapterHref: string) => ipcRenderer.invoke('library:readEpubChapter', filePath, chapterHref),
    getWatchOrder: (seriesTitle: string, category: string) => ipcRenderer.invoke('library:getWatchOrder', seriesTitle, category),
    getWatchGuide: (seriesTitle: string, category: string) => ipcRenderer.invoke('library:getWatchGuide', seriesTitle, category),
    markOpened: (filePath: string) => ipcRenderer.invoke('library:markOpened', filePath),
    setWatched: (filePath: string, watched: boolean) => ipcRenderer.invoke('library:setWatched', filePath, watched),
    setGenre: (filePath: string, genre: string | null) => ipcRenderer.invoke('library:setGenre', filePath, genre),
    getMusicPlaylists: () => ipcRenderer.invoke('library:getMusicPlaylists'),
    downloadYouTube: (args: { urls: { url: string; title: string; artist?: string }[]; playlist: string; artist?: string }) =>
      ipcRenderer.invoke('library:downloadYouTube', args),
    downloadYouTubePlaylist: (args: { url: string; playlist: string; artist?: string }) =>
      ipcRenderer.invoke('library:downloadYouTubePlaylist', args),
    onDownloadProgress: (cb: (progress: DownloadProgress) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: DownloadProgress): void => cb(progress)
      ipcRenderer.on('download:progress', handler)
      return () => ipcRenderer.removeListener('download:progress', handler)
    }
  },

  // Favourites
  playlist: {
    getFavourites: (): Promise<string[]> => ipcRenderer.invoke('playlist:getFavourites'),
    setFavourite: (albumPath: string, isFav: boolean): Promise<void> => ipcRenderer.invoke('playlist:setFavourite', albumPath, isFav)
  },

  // Playback
  playback: {
    openFile:  (filePath: string) => ipcRenderer.invoke('playback:openFile', filePath),
    openVideo: (filePath: string, category?: string, startSeconds?: number, upNext?: { filePath: string; title: string; startSeconds?: number }[], title?: string) =>
      ipcRenderer.invoke('playback:openVideo', filePath, category, startSeconds, upNext, title),
    openAudio: (filePath: string) => ipcRenderer.invoke('playback:openAudio', filePath),
    getProgress: (filePaths: string[]): Promise<Record<string, VideoProgress>> => ipcRenderer.invoke('playback:getProgress', filePaths),
    clearProgress: (filePath: string): Promise<void> => ipcRenderer.invoke('playback:clearProgress', filePath),
    saveReadingProgress: (filePath: string, position: number, total: number, finished: boolean): Promise<void> =>
      ipcRenderer.invoke('reading:saveProgress', filePath, position, total, finished),
    onProgressChanged: (cb: () => void) => {
      const listener = (): void => cb()
      ipcRenderer.on('playback:progressChanged', listener)
      return () => ipcRenderer.removeListener('playback:progressChanged', listener)
    },
    launchGame: (gamePath: string, platform: string) =>
      ipcRenderer.invoke('playback:launchGame', gamePath, platform),
    onMusicPause: (cb: () => void) => {
      ipcRenderer.on('music:pause', cb)
      return () => ipcRenderer.removeListener('music:pause', cb)
    },
    onPlaytimeUpdate: (cb: (p: { filePath: string; secondsAdded: number }) => void) => {
      const listener = (_e: unknown, p: { filePath: string; secondsAdded: number }): void => cb(p)
      ipcRenderer.on('playtime:updated', listener)
      return () => ipcRenderer.removeListener('playtime:updated', listener)
    }
  },

  // Controller bindings
  controller: {
    getBindings: () => ipcRenderer.invoke('controller:getBindings'),
    setBindings: (bindings: unknown[]) => ipcRenderer.invoke('controller:setBindings', bindings),
    resetBindings: () => ipcRenderer.invoke('controller:resetBindings')
  },

  // Keyboard bindings
  keyboard: {
    getBindings: () => ipcRenderer.invoke('keyboard:getBindings'),
    setBindings: (bindings: unknown[]) => ipcRenderer.invoke('keyboard:setBindings', bindings),
    resetBindings: () => ipcRenderer.invoke('keyboard:resetBindings')
  },

  // Cold-store drive label (retained from legacy sync; the mirror sync itself
  // is retired — additive sync lives on the Storage page).
  sync: {
    getBackupLabel: () => ipcRenderer.invoke('sync:getBackupLabel'),
    setBackupLabel: (label: string) => ipcRenderer.invoke('sync:setBackupLabel', label),
    findDrive: (label: string) => ipcRenderer.invoke('sync:findDrive', label)
  },

  // Storage (cold-store sync)
  storage: {
    getDrives: () => ipcRenderer.invoke('storage:getDrives'),
    listFolder: (side: 'vault' | 'cold', relPath: string) =>
      ipcRenderer.invoke('storage:listFolder', { side, relPath }),
    checkConflicts: (items: { side: 'vault' | 'cold'; relPath: string }[], destSide: 'vault' | 'cold') =>
      ipcRenderer.invoke('storage:checkConflicts', { items, destSide }),
    runTransfer: (req: unknown) => ipcRenderer.invoke('storage:runTransfer', req),
    getFolderSize: (side: 'vault' | 'cold', relPath: string) =>
      ipcRenderer.invoke('storage:getFolderSize', { side, relPath }),
    syncNewItems: () => ipcRenderer.invoke('storage:syncNewItems'),
    onProgress: (cb: (p: StorageTransferProgress) => void) => {
      const listener = (_e: unknown, p: StorageTransferProgress): void => cb(p)
      ipcRenderer.on('storage:progress', listener)
      return () => ipcRenderer.removeListener('storage:progress', listener)
    }
  },

  // App settings
  settings: {
    get: (key: string, fallback: string) => ipcRenderer.invoke('settings:get', key, fallback),
    set: (key: string, value: string) => ipcRenderer.invoke('settings:set', key, value),
    setSync: (key: string, value: string) => ipcRenderer.sendSync('settings:set-sync', key, value)
  },

  // YouTube videos
  youtube: {
    getPlaylists: (): Promise<string[]> => ipcRenderer.invoke('youtube:getPlaylists'),
    getPlaylistCovers: (): Promise<Record<string, string | null>> => ipcRenderer.invoke('youtube:getPlaylistCovers'),
    downloadVideo: (args: { urls: { url: string; title: string }[]; playlistName: string | null }) =>
      ipcRenderer.invoke('youtube:downloadVideo', args),
    getCookieStatus: () => ipcRenderer.invoke('youtube:getCookieStatus'),
    refreshCookies:  () => ipcRenderer.invoke('youtube:refreshCookies')
  },

  // CBZ reader
  manga: {
    openCbz: (filePath: string) => ipcRenderer.invoke('manga:openCbz', filePath),
    closeCbz: () => ipcRenderer.invoke('manga:closeCbz')
  },

  // Book reader: bookmarks and per-book setting overrides
  books: {
    getBookmarks:   (filePath: string) => ipcRenderer.invoke('books:getBookmarks', filePath),
    addBookmark:    (filePath: string, b: { position: number; chapter: string; snippet: string }) =>
      ipcRenderer.invoke('books:addBookmark', filePath, b),
    removeBookmark: (id: number) => ipcRenderer.invoke('books:removeBookmark', id),
    getSettings:    (filePath: string) => ipcRenderer.invoke('books:getSettings', filePath),
    setSettings:    (filePath: string, json: string | null) => ipcRenderer.invoke('books:setSettings', filePath, json)
  },

  // Manga/comics series watched for new chapters, by series folder path
  watchlist: {
    get:     (folders: string[]) => ipcRenderer.invoke('watchlist:get', folders),
    set:     (folder: string, watching: boolean) => ipcRenderer.invoke('watchlist:set', folder, watching),
    checked: (folder: string) => ipcRenderer.invoke('watchlist:checked', folder),
    getMeta: (folders: string[]) => ipcRenderer.invoke('watchlist:getMeta', folders),
    checkOnline: (folder: string) => ipcRenderer.invoke('watchlist:checkOnline', folder)
  },

  // System info
  system: {
    getInfo:    () => ipcRenderer.invoke('system:getInfo'),
    getAppInfo: () => ipcRenderer.invoke('system:getAppInfo'),
    getGameRequirements: (exePath: string) => ipcRenderer.invoke('system:getGameRequirements', exePath)
  },

  // Vault Pad: controllers read by the helper (see main/vaultPad.ts)
  pad: {
    snapshot: () => ipcRenderer.invoke('pad:snapshot'),
    getTrackpad: () => ipcRenderer.invoke('pad:getTrackpad'),
    setTrackpad: (settings: unknown) => ipcRenderer.invoke('pad:setTrackpad', settings),
    onEvent: (cb: (ev: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, ev: unknown): void => cb(ev)
      ipcRenderer.on('pad:event', handler)
      return () => ipcRenderer.removeListener('pad:event', handler)
    }
  },

  // Vault Pad's controller add-on (main/padAddonHost.ts)
  padAddon: {
    gameStatus:  (exe: string) => ipcRenderer.invoke('padAddon:gameStatus', exe),
    setGame:     (exe: string, on: boolean) => ipcRenderer.invoke('padAddon:setGame', exe, on),
    setEmulator: (name: string, on: boolean) => ipcRenderer.invoke('padAddon:setEmulator', name, on),
    list:        () => ipcRenderer.invoke('padAddon:list'),
    removeAll:   () => ipcRenderer.invoke('padAddon:removeAll')
  },
  // A game's controller map, applied by the add-on (main/controllerMap.ts)
  controls: {
    get: (filePath: string, platform: string) => ipcRenderer.invoke('controls:get', filePath, platform),
    set: (filePath: string, map: unknown) => ipcRenderer.invoke('controls:set', filePath, map)
  },

  // Platform info
  platform: process.platform
})
