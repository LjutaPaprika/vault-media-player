import styles from './FinishedRibbon.module.css'

const LEAF = 'M-3.4 0Q0 -3.6 3.4 0Q0 3.6 -3.4 0z'
const LEAVES = [
  'translate(8.14 19.41) rotate(158.0)',
  'translate(4.70 16.42) rotate(188.0)',
  'translate(3.22 12.11) rotate(218.0)',
  'translate(4.09 7.64) rotate(248.0)',
  'translate(7.08 4.20) rotate(278.0)',
  'translate(15.86 19.41) rotate(22.0)',
  'translate(19.30 16.42) rotate(-8.0)',
  'translate(20.78 12.11) rotate(-38.0)',
  'translate(19.91 7.64) rotate(-68.0)',
  'translate(16.92 4.20) rotate(-98.0)'
]

/**
 * The mark of something finished: a gold fold across the poster's corner, with a laurel wreath for a game and
 * a tick for a series.
 */
export default function FinishedRibbon({ kind }: { kind: 'game' | 'series' }): JSX.Element {
  if (kind === 'series') {
    return (
      <span className={styles.ribbon} role="img" aria-label="Series complete">
        <svg viewBox="0 0 24 24" aria-hidden>
          <path d="M4.5 12.8l5 5L19.8 7" fill="none" stroke="currentColor" strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    )
  }
  return (
    <span className={styles.ribbon} role="img" aria-label="Finished">
      <svg viewBox="0 0 24 24" aria-hidden>
        {LEAVES.map((t) => <path key={t} d={LEAF} transform={t} fill="currentColor" />)}
        <path
          d="M12.00 18.30A6.8 6.8 0 0 1 7.63 6.29 M12.00 18.30A6.8 6.8 0 0 0 16.37 6.29"
          fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"
        />
      </svg>
    </span>
  )
}
