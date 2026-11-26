import { useEffect, useState } from 'react'
import { useAppStore } from './store/appStore'
import { useIdleGameStore, initGameSave } from './store/idleGameStore'
import {
  applyAccentColor, applyColor,
  DEFAULT_ACCENT, DEFAULT_PILL_LAST_WATCHED, DEFAULT_PILL_EXTRA,
  DEFAULT_SIDEBAR_ACTIVE, DEFAULT_EPISODE_BADGE, DEFAULT_MUSIC_PROGRESS,
  DEFAULT_GENRE_PILL
} from './utils/accent'
import TitleBar from './components/TitleBar'
import Sidebar from './components/Sidebar'
import MusicPlayerBar from './components/MusicPlayerBar'
import TransferIndicator from './components/TransferIndicator'
import { MusicPlayerProvider } from './context/MusicPlayerContext'
import SetupScreen from './pages/SetupScreen'
import MoviesPage from './pages/MoviesPage'
import TVPage from './pages/TVPage'
import AnimePage from './pages/AnimePage'
import MusicPage from './pages/MusicPage'
import BooksPage from './pages/BooksPage'
import MangaPage from './pages/MangaPage'
import ComicsPage from './pages/ComicsPage'
import GamesPage from './pages/GamesPage'
import YouTubePage from './pages/YouTubePage'
import HomePage from './pages/HomePage'
import ArcadePage from './pages/ArcadePage'
import StatsPage from './pages/StatsPage'
import StoragePage from './pages/StoragePage'
import SettingsPage from './pages/SettingsPage'
import VaultMark from './components/VaultMark'
import { focusSidebar, isPadEscape, startPadNav } from './nav/padNav'

const PAGES: Record<string, JSX.Element> = {
  home:     <HomePage />,
  movies:   <MoviesPage />,
  tv:       <TVPage />,
  anime:    <AnimePage />,
  youtube:  <YouTubePage />,
  music:    <MusicPage />,
  books:    <BooksPage />,
  manga:    <MangaPage />,
  comics:   <ComicsPage />,
  games:    <GamesPage />,
  arcade:   <ArcadePage />,
  stats:    <StatsPage />,
  storage:  <StoragePage />,
  settings: <SettingsPage />
}

export default function App(): JSX.Element {
  const { activePage, libraryLabel, setLibrary, popNav, veil } = useAppStore()
  const [configLoading, setConfigLoading] = useState(true)
  useEffect(() => {
    const id = setInterval(() => useIdleGameStore.getState().tick(), 1000)
    return () => clearInterval(id)
  }, [])

  // The controller's navigator, for every screen (src/renderer/src/nav)
  useEffect(() => startPadNav({
    page: () => useAppStore.getState().activePage,
    setZone: (zone) => { if (useAppStore.getState().focusZone !== zone) useAppStore.getState().setFocusZone(zone) }
  }), [])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent): void {
      if (e.key !== 'Escape') return
      // B on the controller that nothing closer took (no popup, no detail page): to the sidebar. Esc on the
      // keyboard keeps going back a page.
      if (isPadEscape(e)) focusSidebar()
      else popNav()
    }
    // Bubbling phase — detail pages use capture phase with stopImmediatePropagation to take priority
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [popNav])

  useEffect(() => {
    const minDelay = new Promise((r) => setTimeout(r, 1000))
    const configFetch = window.api.library.getConfig().then((config) => {
      if (config.label) setLibrary(config.label, config.resolvedPath)
    })
    const colorFetches = Promise.all([
      window.api.settings.get('accentColor',      DEFAULT_ACCENT).then(applyAccentColor),
      window.api.settings.get('pillLastWatched',  DEFAULT_PILL_LAST_WATCHED).then((h) => applyColor('--pill-last-watched', h)),
      window.api.settings.get('pillExtra',        DEFAULT_PILL_EXTRA).then((h) => applyColor('--pill-extra', h)),
      window.api.settings.get('sidebarActive',    DEFAULT_SIDEBAR_ACTIVE).then((h) => applyColor('--sidebar-active', h)),
      window.api.settings.get('episodeBadge',     DEFAULT_EPISODE_BADGE).then((h) => applyColor('--episode-badge', h)),
      window.api.settings.get('musicProgress',    DEFAULT_MUSIC_PROGRESS).then((h) => applyColor('--music-progress', h)),
      window.api.settings.get('genrePill',        DEFAULT_GENRE_PILL).then((h) => applyColor('--genre-pill', h)),
    ])
    Promise.all([minDelay, configFetch, colorFetches, initGameSave()]).then(() => setConfigLoading(false))
  }, [])

  if (configLoading) {
    return (
      <div style={{
        display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center',
        height: '100%', background: 'var(--bg-base)', gap: 20,
        animation: 'fadeIn 0.3s ease'
      }}>
        <VaultMark size={64} />
        <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.18em', textTransform: 'uppercase', color: 'var(--text-muted)' }}>
          Vault
        </span>
      </div>
    )
  }

  // No label saved yet — first time setup
  if (!libraryLabel) {
    return (
      <div className="app">
        <TitleBar />
        <SetupScreen />
      </div>
    )
  }

  return (
    <MusicPlayerProvider>
      <div className="app">
        <TitleBar />
        <div className="app-body">
          <Sidebar />
          <div className="content-wrap">
            <main className="content" data-pad-region="content">{PAGES[activePage] ?? <HomePage />}</main>
            {/* Covers the content while Home sends you to something on another
                shelf (and on the way back), so the shelf in between never flashes. */}
            <div className={`nav-veil ${veil ? 'nav-veil-on' : ''}`} />
          </div>
        </div>
        <MusicPlayerBar />
        <TransferIndicator />
      </div>
    </MusicPlayerProvider>
  )
}
