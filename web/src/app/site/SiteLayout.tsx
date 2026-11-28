import type { ReactNode } from 'react'
import { useLocation } from 'react-router'
import { signInHref } from '../session/sign-in'
import { useSession, useSignOut } from '../session/use-session'
import { SiteFooter } from './SiteFooter'
import { SiteHeader } from './SiteHeader'
import styles from './SiteLayout.module.css'

interface SiteLayoutProps {
  children: ReactNode
}

/** A public page on cream: header, content, footer. */
export function SiteLayout({ children }: SiteLayoutProps) {
  const session = useSession()
  const signOut = useSignOut()
  const location = useLocation()
  return (
    <div className={styles.page}>
      <SiteHeader session={session} signInHref={signInHref(location)} onSignOut={signOut} />
      <main className={styles.main}>{children}</main>
      <SiteFooter />
    </div>
  )
}
