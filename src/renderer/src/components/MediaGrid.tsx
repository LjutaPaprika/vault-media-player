import { useRef, useEffect, useState } from 'react'
import PosterImage from './PosterImage'
import LibraryArchiveModal from './LibraryArchiveModal'
import { useAppStore } from '../store/appStore'
import { usePadBack } from '../nav/hooks'
import { useEscapeKey } from '../hooks/useEscapeKey'
import { isPadMode } from '../nav/padNav'
import { deriveArchiveRelPath } from '../utils/archivePath'
import WatchedBar from './WatchedBar'
import FinishedRibbon from './FinishedRibbon'
import styles from './MediaGrid.module.css'

export interface MediaCard {
  id: number
  title: string
  year?: number | null
  posterPath?: string | null
  subtitle?: string
  filePath?: string | null
  complete?: boolean
  platform?: string | null
  playSeconds?: number
  /** Share gone through, 0–1, drawn as a bar along the bottom of the poster. */
  progress?: number | null
  /** Watched for new chapters: a small star on the poster. */
  starred?: boolean
  /** A finished game: a gold ribbon across the poster's corner. */
  finished?: boolean
  finishedAt?: number | null
}

/** An extra right-click entry the page adds for a card. */
export interface CardMenuItem { label: string; onClick: () => void }

interface Props {
  items: MediaCard[]
  onSelect: (item: MediaCard) => void
  emptyMessage?: string
  /** Category of items in this grid — enables right-click Archive action when set. */
  category?: string
  /** Ignore keyboard and controller input, e.g. while a modal is open over the grid. */
  suspended?: boolean
  /** Right-click entries for a card, listed above Archive. */
  menuFor?: (item: MediaCard) => CardMenuItem[]
}

interface ContextMenuState {
  x: number
  y: number
  relPath: string | null
  extra: CardMenuItem[]
}

export default function MediaGrid({ items, onSelect, emptyMessage = 'No items found.', category, suspended = false, menuFor }: Props): JSX.Element {
  const { focusZone, setFocusZone } = useAppStore()
  const [focusedIdx, setFocusedIdx] = useState(0)
  const cardRefs = useRef<(HTMLButtonElement | null)[]>([])
  const gridRef = useRef<HTMLDivElement | null>(null)
  const isFocused = focusZone === 'content'
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [archiveTarget, setArchiveTarget] = useState<string | null>(null)

  function handleContextMenu(e: React.MouseEvent, item: MediaCard): void {
    const extra = menuFor?.(item) ?? []
    const relPath = category && item.filePath ? deriveArchiveRelPath(item.filePath, category) : null
    if (!relPath && extra.length === 0) return
    e.preventDefault()
    setContextMenu({ x: e.clientX, y: e.clientY, relPath, extra })
  }

  useEffect(() => {
    if (!contextMenu) return
    const close = (): void => setContextMenu(null)
    window.addEventListener('click', close)
    window.addEventListener('keydown', close)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', close)
    }
  }, [contextMenu])

  function getCols(): number {
    const w = gridRef.current?.clientWidth ?? 800
    // Match CSS: repeat(auto-fill, minmax(155px, 1fr)) gap: 20px
    return Math.max(1, Math.floor((w + 20) / 175))
  }

  function move(dir: 'up' | 'down' | 'left' | 'right'): void {
    if (!items.length) return
    const cols = getCols()
    setFocusedIdx((prev) => {
      let next = prev
      if (dir === 'right') next = Math.min(prev + 1, items.length - 1)
      if (dir === 'left')  next = Math.max(prev - 1, 0)
      if (dir === 'down')  next = Math.min(prev + cols, items.length - 1)
      if (dir === 'up')    next = Math.max(prev - cols, 0)
      cardRefs.current[next]?.focus()
      return next
    })
  }

  // Keyboard: only active when content owns focus
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent): void {
      if (!isFocused || suspended) return
      if (e.key === 'ArrowRight')              move('right')
      if (e.key === 'ArrowLeft')               move('left')
      if (e.key === 'ArrowDown')               move('down')
      if (e.key === 'ArrowUp')                 move('up')
      if (e.key === 'Enter' || e.key === ' ') {
        // This opens the card itself, so the browser mustn't also "click" what has
        // focus once the key is done: by then that's the Play button of what just
        // opened, and one press opened a movie and started it. (Not in a text
        // field, where the key still has to type.)
        const typing = ['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement | null)?.tagName ?? '')
        if (!typing) e.preventDefault()
        // A held key opens once (Enter's repeats are dropped app-wide; Space's here)
        if (!e.repeat && items[focusedIdx]) onSelect(items[focusedIdx])
      }
      if (e.key === 'Escape')                  setFocusZone('sidebar')
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [items, onSelect, focusedIdx, isFocused, suspended])

  // The controller moves over the cards with the app's pad navigator (src/renderer/src/nav), which remembers
  // the card per section (data-pad-id) and starts on the first (data-pad-default). B closes the menu.
  usePadBack(() => setContextMenu(null), contextMenu !== null)
  // Esc closes the menu too, instead of also going back a page.
  useEscapeKey(() => setContextMenu(null), contextMenu !== null)

  // When the keyboard enters the content zone, highlight the first card. Not when focus is already in the
  // content, and not with the controller, whose navigator picks the card (the one you came back from).
  useEffect(() => {
    const a = document.activeElement
    const fromOutside = !a || a === document.body || !!a.closest('[data-pad-region="sidebar"]')
    if (isFocused && items.length && fromOutside && !isPadMode()) {
      setFocusedIdx(0)
      cardRefs.current[0]?.focus()
    }
  }, [isFocused])

  if (!items.length) {
    return <p className={styles.empty}>{emptyMessage}</p>
  }

  return (
    <div
      className={styles.grid}
      ref={gridRef}
      onClick={() => setFocusZone('content')}
    >
      {items.map((item, i) => (
        <button
          key={item.id}
          ref={(el) => (cardRefs.current[i] = el)}
          data-pad-id={`card-${item.id}`}
          data-pad-default={i === 0 || undefined}
          data-pad-own-ring
          className={`${styles.card} ${isFocused && i === focusedIdx ? styles.controllerFocus : ''}`}
          onFocus={() => setFocusedIdx(i)}
          onClick={() => onSelect(item)}
          onContextMenu={(e) => handleContextMenu(e, item)}
          tabIndex={isFocused && i === focusedIdx ? 0 : -1}
        >
          <div className={styles.poster}>
            {item.posterPath
              ? <PosterImage filePath={item.posterPath} title={item.title} />
              : <div className={styles.placeholder}>{item.title.charAt(0)}</div>
            }
            {item.complete && <FinishedRibbon kind="series" />}
            {item.starred && <span className={styles.starBadge} title="Watching for new chapters">★</span>}
            {item.finished && <FinishedRibbon kind="game" />}
            {item.progress != null && item.progress > 0 && <WatchedBar fraction={item.progress} />}
          </div>
          <div className={styles.info}>
            <span className={styles.cardTitle}>{item.title}</span>
            {(item.year || item.subtitle) && (
              <span className={styles.cardMeta}>{item.subtitle ?? item.year}</span>
            )}
          </div>
        </button>
      ))}
      {contextMenu && (
        <div
          data-pad-scope
          className={styles.contextMenu}
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {contextMenu.extra.map((m) => (
            <button
              key={m.label}
              className={styles.contextMenuItem}
              onClick={() => { setContextMenu(null); m.onClick() }}
            >{m.label}</button>
          ))}
          {contextMenu.relPath && (
            <button
              className={styles.contextMenuItem}
              onClick={() => {
                setArchiveTarget(contextMenu.relPath)
                setContextMenu(null)
              }}
            >📦 Archive to cold store</button>
          )}
        </div>
      )}
      {archiveTarget && (
        <LibraryArchiveModal
          relPath={archiveTarget}
          onClose={() => setArchiveTarget(null)}
        />
      )}
    </div>
  )
}
