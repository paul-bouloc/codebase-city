import type { ReactNode } from 'react'
import { Icon } from '../brand/Icon'
import styles from './AlertBanner.module.css'

export type BannerTone = 'warning' | 'error'

interface AlertBannerProps {
  tone: BannerTone
  // The fact, in bold: "Daily limit reached at 3:12 PM."
  fact: ReactNode
  // The detail after it.
  children?: ReactNode
  // A small secondary button on the right.
  action?: ReactNode
}

// A full-width alert at the top of the dashboard. Not a live region: its text changes as time
// passes ("stuck for 12 minutes"), which would be read at every refresh. The page announces a new
// one, once.
export function AlertBanner({ tone, fact, children, action }: AlertBannerProps) {
  return (
    <div className={`${styles.banner} ${styles[tone]}`}>
      <Icon
        name={tone === 'error' ? 'alert-circle' : 'warning'}
        size={20}
        className={styles.icon}
      />
      <p className={styles.text}>
        <strong className={styles.fact}>{fact}</strong>
        {children && <> {children}</>}
      </p>
      {action && <div className={styles.action}>{action}</div>}
    </div>
  )
}

interface AlertBannersProps {
  // The most serious first.
  children: ReactNode
}

// The stack of banners, 6 apart. Nothing at all when every banner is absent: no empty box.
export function AlertBanners({ children }: AlertBannersProps) {
  const present = Array.isArray(children) ? children.some(Boolean) : Boolean(children)
  return present ? <div className={styles.stack}>{children}</div> : null
}
