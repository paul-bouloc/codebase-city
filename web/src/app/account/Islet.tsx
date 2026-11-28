import styles from './Islet.module.css'

// A small island on its patch of sea, for the end of the account. Decorative.
export function Islet() {
  return (
    <svg className={styles.islet} aria-hidden="true" width="120" height="78" viewBox="0 0 160 104">
      <ellipse className={styles.sea} cx="80" cy="80" rx="74" ry="20" />
      <ellipse className={styles.shore} cx="80" cy="76" rx="54" ry="16" />
      <ellipse className={styles.sand} cx="80" cy="71" rx="54" ry="16" />
      <ellipse className={styles.cliff} cx="80" cy="64" rx="38" ry="11" />
      <ellipse className={styles.meadow} cx="80" cy="60" rx="38" ry="11" />
      <path className={styles.wave} d="M50 84c8-4 14-4 22 0" />
    </svg>
  )
}
