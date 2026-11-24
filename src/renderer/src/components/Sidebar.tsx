import { useEffect, useRef, useCallback } from 'react'
import { useAppStore, type Page } from '../store/appStore'
import { useStorageStatsStore } from '../store/storageStatsStore'
import { useController, type ControllerButton } from '../hooks/useController'
import VaultMark from './VaultMark'
import styles from './Sidebar.module.css'

function pctOf(used: number, total: number): number {
  return total > 0 ? Math.round((used / total) * 100) : 0
}

// Pages that render a navigable media grid in the content zone
const CONTENT_PAGES = new Set<Page>(['movies', 'tv', 'anime', 'youtube', 'music', 'books', 'manga', 'comics', 'games', 'arcade'])

const NAV_ITEMS: { id: Page; label: string; icon: string }[] = [
  { id: 'home',     label: 'Home',     icon: '🏠' },
  { id: 'movies',   label: 'Movies',   icon: '🎬' },
  { id: 'tv',       label: 'TV Shows', icon: '📺' },
  { id: 'anime',    label: 'Anime',    icon: '⛩️' },
  { id: 'youtube',  label: 'YouTube',  icon: '▶️' },
  { id: 'music',    label: 'Music',    icon: '🎵' },
  { id: 'books',    label: 'Books',    icon: '📖' },
  { id: 'manga',    label: 'Manga',    icon: '📚' },
  { id: 'comics',   label: 'Comics',   icon: '💥' },
  { id: 'games',    label: 'Games',    icon: '🎮' },
  { id: 'arcade',   label: 'Arcade',   icon: '🕹️' },
  { id: 'stats',    label: 'Stats',    icon: '📊' },
  { id: 'storage',  label: 'Storage',  icon: '💾' },
  { id: 'settings', label: 'Settings', icon: '⚙️' }
]

export default function Sidebar(): JSX.Element {
  const { activePage, setActivePage, focusZone, setFocusZone } = useAppStore()
  const { vault, cold, refresh: refreshStats } = useStorageStatsStore()
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])
  const isFocused = focusZone === 'sidebar'

  // Refresh drive stats on mount and every 60s so the pill stays roughly current.
  useEffect(() => {
    refreshStats()
    const id = setInterval(refreshStats, 60_000)
    return () => clearInterval(id)
  }, [refreshStats])

  function navigate(dir: 'up' | 'down'): void {
    const idx = NAV_ITEMS.findIndex((n) => n.id === activePage)
    const next = dir === 'up' ? idx - 1 : idx + 1
    if (next >= 0 && next < NAV_ITEMS.length) {
      setActivePage(NAV_ITEMS[next].id)
      setFocusZone('sidebar')
      itemRefs.current[next]?.focus()
    }
  }

  function enterContent(): void {
    if (CONTENT_PAGES.has(activePage)) setFocusZone('content')
  }

  // Keyboard: only handle input when sidebar owns focus
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent): void {
      if (!isFocused) return
      if (e.key === 'ArrowUp')                              navigate('up')
      if (e.key === 'ArrowDown')                            navigate('down')
      if (e.key === 'ArrowRight' || e.key === 'Enter') {
        // Entering focuses the page's first card; Enter's own click would then open it.
        if (e.key === 'Enter') e.preventDefault()
        enterContent()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [activePage, isFocused])

  const handleButton = useCallback((btn: ControllerButton) => {
    if (!isFocused) return
    if (btn === 'up')                        navigate('up')
    if (btn === 'down')                      navigate('down')
    if (btn === 'right' || btn === 'confirm') enterContent()
  }, [activePage, isFocused])

  useController({ onButton: handleButton })

  return (
    <nav
      className={`${styles.sidebar} ${isFocused ? styles.focused : ''}`}
      onClick={() => setFocusZone('sidebar')}
    >
      <div className={styles.logo}>
        <VaultMark size={30} className={styles.logoIcon} />
        <span className={styles.logoText}>VAULT</span>
      </div>
      <ul className={styles.nav}>
        {NAV_ITEMS.map((item, i) => (
          <li key={item.id}>
            <button
              ref={(el) => (itemRefs.current[i] = el)}
              className={`${styles.navItem} ${activePage === item.id ? styles.active : ''}`}
              onClick={(e) => {
                e.stopPropagation()
                setActivePage(item.id)
                setFocusZone('sidebar')
              }}
              tabIndex={isFocused ? 0 : -1}
            >
              <span className={styles.icon}>{item.icon}</span>
              <span className={styles.label}>{item.label}</span>
            </button>
          </li>
        ))}
      </ul>
      {(vault || cold) && (
        <div className={styles.spacer} />
      )}
      {(vault || cold) && (
        <button
          className={styles.storagePill}
          onClick={(e) => {
            e.stopPropagation()
            setActivePage('storage')
            setFocusZone('sidebar')
          }}
          title="Open Storage page"
        >
          {vault && (() => {
            const used = vault.totalBytes - vault.freeBytes
            const pct  = pctOf(used, vault.totalBytes)
            const tone = pct >= 90 ? styles.pillCritical : pct >= 75 ? styles.pillWarn : ''
            return (
              <div className={`${styles.pillRow} ${tone}`}>
                <span className={styles.pillLabel}>Vault</span>
                <span className={styles.pillPct}>{pct}%</span>
              </div>
            )
          })()}
          {cold && (() => {
            const used = cold.totalBytes - cold.freeBytes
            const pct  = pctOf(used, cold.totalBytes)
            const tone = pct >= 90 ? styles.pillCritical : pct >= 75 ? styles.pillWarn : ''
            return (
              <div className={`${styles.pillRow} ${tone}`}>
                <span className={styles.pillLabel}>Cold</span>
                <span className={styles.pillPct}>{pct}%</span>
              </div>
            )
          })()}
        </button>
      )}
    </nav>
  )
}
