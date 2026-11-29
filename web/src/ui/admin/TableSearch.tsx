import { Icon } from '../brand/Icon'
import styles from './TableSearch.module.css'

interface TableSearchProps {
  // Both the placeholder and the name: "Search by login".
  placeholder: string
  value: string
  // Called on every keystroke: the table filters while one types.
  onChange: (value: string) => void
}

// The search box above an admin table, 220 × 40.
export function TableSearch({ placeholder, value, onChange }: TableSearchProps) {
  return (
    <label className={styles.field}>
      <Icon name="search" size={16} />
      <input
        className={styles.input}
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  )
}
