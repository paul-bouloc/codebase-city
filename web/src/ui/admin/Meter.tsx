import styles from './Meter.module.css'

export interface MeterProps {
  value: number
  max: number
  // What it measures, and against what: "Analyses today, of the daily site limit".
  label: string
}

// A bar filled up to a ceiling.
export function Meter({ value, max, label }: MeterProps) {
  const share = max > 0 ? Math.min(Math.max(value / max, 0), 1) : 0
  return (
    <>
      {/* A native meter for assistive tech; the bar is only a picture of it. */}
      <meter className="visually-hidden" aria-label={label} min={0} max={max} value={value} />
      <span className={styles.meter} aria-hidden="true">
        <span className={styles.fill} style={{ width: `${share * 100}%` }} />
      </span>
    </>
  )
}
