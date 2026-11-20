import styles from './ReaderNav.module.css'

/** One neighbouring entry of the series being read. */
export interface ReaderNavTarget {
  /** "Ch. 215 - The Hawk" */
  label: string
  onOpen: () => void
}

export interface ReaderNavProps {
  prev: ReaderNavTarget | null
  next: ReaderNavTarget | null
  /** "chapter", "volume" or "entry", for the button tooltips */
  unit: string
}

/** Previous / next entry buttons for a reader header. */
export default function ReaderNav({ prev, next, unit }: ReaderNavProps): JSX.Element | null {
  if (!prev && !next) return null
  return (
    <div className={styles.nav}>
      <button type="button" className={styles.btn} disabled={!prev} onClick={prev?.onOpen} title={prev ? `Previous ${unit}: ${prev.label}` : `No previous ${unit}`}>
        ‹ Prev
      </button>
      <button type="button" className={styles.btn} disabled={!next} onClick={next?.onOpen} title={next ? `Next ${unit}: ${next.label}` : `No next ${unit}`}>
        Next ›
      </button>
    </div>
  )
}

/** The card after the last page: what comes next, one click away. */
export function ReaderEndCard({ prev, next, unit }: ReaderNavProps): JSX.Element {
  return (
    <div className={styles.end}>
      <span className={styles.endLabel}>End of {unit}</span>
      {next ? (
        <button type="button" className={styles.endNext} onClick={next.onOpen}>
          <span className={styles.endKicker}>Next {unit}</span>
          <span className={styles.endTitle}>{next.label}</span>
        </button>
      ) : (
        <span className={styles.endNone}>That's the last {unit} in this series.</span>
      )}
      {prev && (
        <button type="button" className={styles.endPrev} onClick={prev.onOpen}>‹ {prev.label}</button>
      )}
    </div>
  )
}
