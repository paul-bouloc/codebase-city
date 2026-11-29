import { Avatar } from '../account/Avatar'
import { Icon } from '../brand/Icon'
import type { IconName } from '../brand/icons'
import { Logo } from '../brand/Logo'
import styles from './AdminNav.module.css'

const TEXT = {
  nav: 'Administration',
  name: 'Codebase City',
  eyebrow: 'ADMIN',
  publicSite: 'View the public site',
  signOut: 'Sign out',
}

export interface AdminNavItem {
  key: string
  href: string
  label: string
  icon: IconName
  // Written as it reads: "1,284", "2 building".
  count?: string
}

export interface AdminAccount {
  login: string
  avatarSrc?: string
  // "Owner"
  role: string
}

interface AdminNavProps {
  items: readonly AdminNavItem[]
  // The key of the page shown.
  current: string
  publicHref: string
  account: AdminAccount
  onSignOut: () => void
}

// The 232 px rail on the left of every admin page.
export function AdminNav({ items, current, publicHref, account, onSignOut }: AdminNavProps) {
  return (
    <nav aria-label={TEXT.nav} className={styles.nav}>
      <div className={styles.brand}>
        {/* The name is written next to it. */}
        <span aria-hidden="true" className={styles.mark}>
          <Logo variant="mark" size={28} />
        </span>
        <span className={styles.brandText}>
          <span className={styles.name}>{TEXT.name}</span>
          <span className={styles.eyebrow}>{TEXT.eyebrow}</span>
        </span>
      </div>

      <ul className={styles.links}>
        {items.map((item) => {
          const here = item.key === current
          return (
            <li key={item.key}>
              <a
                href={item.href}
                aria-current={here ? 'page' : undefined}
                className={here ? `${styles.link} ${styles.current}` : styles.link}
              >
                <Icon name={item.icon} size={18} />
                <span className={styles.label}>{item.label}</span>
                {item.count && <span className={styles.count}>{item.count}</span>}
              </a>
            </li>
          )
        })}
      </ul>

      <div className={styles.foot}>
        <a href={publicHref} className={styles.publicLink}>
          <Icon name="external" size={16} />
          {TEXT.publicSite}
        </a>
        <div className={styles.account}>
          <Avatar login={account.login} src={account.avatarSrc} size={32} />
          <span className={styles.who}>
            <span className={styles.login}>{account.login}</span>
            <span className={styles.role}>{account.role}</span>
          </span>
          <button
            type="button"
            className={styles.signOut}
            aria-label={TEXT.signOut}
            onClick={onSignOut}
          >
            <Icon name="sign-out" size={18} />
          </button>
        </div>
      </div>
    </nav>
  )
}
