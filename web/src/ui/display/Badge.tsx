import type { FileRole, Language } from '../../data/file-kinds'
import { Icon } from '../brand/Icon'
import type { IconName } from '../brand/icons'
import { Spinner } from '../feedback/Spinner'
import styles from './Badge.module.css'
import { LANGUAGE_LABELS } from './language-labels'
import { ROLE_NAMES } from './role-names'

export type AnalysisStatus = 'queued' | 'building' | 'done' | 'failed' | 'cancelled'

const STATUS_LABELS: Record<AnalysisStatus, string> = {
  queued: 'Queued',
  building: 'Building',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
}

// `building` shows the spinner instead of an icon.
const STATUS_ICONS: Record<Exclude<AnalysisStatus, 'building'>, IconName> = {
  queued: 'clock',
  done: 'check',
  failed: 'close',
  cancelled: 'minus',
}

// An account's state in the admin.
export type UserStatus = 'active' | 'blocked'

const USER_STATUSES: Record<UserStatus, { label: string; icon: IconName }> = {
  active: { label: 'Active', icon: 'check' },
  blocked: { label: 'Blocked', icon: 'minus-circle' },
}

const TEXT = {
  likely: 'likely',
}

export type BadgeProps =
  // A role found by a heuristic rather than a measure is shown as "likely", with a dashed border.
  | { kind: 'role'; fileRole: FileRole; likely?: boolean }
  // `name` writes a language without an analyzer ("PowerShell"), drawn in the `other` colour.
  | { kind: 'language'; language: Language; name?: string }
  | { kind: 'status'; status: AnalysisStatus }
  | { kind: 'user'; status: UserStatus }
  // A neutral word: a symbol's kind ("class"), a folder's size ("9 files"). `wraps` lets a
  // sentence go onto a second line rather than out of a narrow box.
  | { kind: 'tag'; label: string; wraps?: boolean }

export function Badge(props: BadgeProps) {
  if (props.kind === 'role') {
    const classes = [styles.badge, styles.role, props.likely && styles.likely]
      .filter(Boolean)
      .join(' ')
    return (
      <span className={classes}>
        <Icon name={props.fileRole} size={14} />
        {ROLE_NAMES[props.fileRole]}
        {props.likely && ` · ${TEXT.likely}`}
      </span>
    )
  }

  if (props.kind === 'language') {
    return (
      <span className={`${styles.badge} ${styles.language}`} data-language={props.language}>
        <span className={styles.dot} />
        {props.name ?? LANGUAGE_LABELS[props.language]}
      </span>
    )
  }

  if (props.kind === 'tag') {
    return (
      <span className={props.wraps ? `${styles.badge} ${styles.wraps}` : styles.badge}>
        {props.label}
      </span>
    )
  }

  if (props.kind === 'user') {
    const { label, icon } = USER_STATUSES[props.status]
    return (
      <span className={`${styles.badge} ${styles[props.status]}`}>
        <Icon name={icon} size={14} />
        {label}
      </span>
    )
  }

  const { status } = props
  return (
    <span className={`${styles.badge} ${styles[status]}`}>
      {status === 'building' ? (
        <Spinner className={styles.spinner} />
      ) : (
        <Icon name={STATUS_ICONS[status]} size={14} />
      )}
      {STATUS_LABELS[status]}
    </span>
  )
}
