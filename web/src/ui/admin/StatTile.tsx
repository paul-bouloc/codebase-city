import type { ReactNode } from 'react'
import { Meter, type MeterProps } from './Meter'
import styles from './StatTile.module.css'

export interface StatBreakdownItem {
  label: string
  count: ReactNode
}

interface StatTileProps {
  label: string
  // Already formatted: "143", "41 min".
  value: ReactNode
  // Beside the value, quieter: "/ 200", "building".
  unit?: string
  // One line under the value: "57 left · resets at 1:00 AM".
  context?: ReactNode
  // Only when there is a ceiling.
  meter?: MeterProps
  // Pairs of label and count in two columns: the causes of failure.
  breakdown?: StatBreakdownItem[]
}

// One number for the admin dashboard: its label, its value, one line of context.
export function StatTile({ label, value, unit, context, meter, breakdown }: StatTileProps) {
  return (
    <div className={styles.tile}>
      <p className={styles.label}>{label}</p>
      <p className={styles.value}>
        {value}
        {unit && <span className={styles.unit}> {unit}</span>}
      </p>
      {meter && <Meter {...meter} />}
      {breakdown && breakdown.length > 0 && (
        <dl className={styles.breakdown}>
          {breakdown.map((item) => (
            <div key={item.label} className={styles.pair}>
              <dt title={item.label}>{item.label}</dt>
              <dd>{item.count}</dd>
            </div>
          ))}
        </dl>
      )}
      {context && <p className={styles.context}>{context}</p>}
    </div>
  )
}
