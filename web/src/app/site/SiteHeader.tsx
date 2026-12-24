import { AccountMenu } from '../../ui/account/AccountMenu'
import { QuotaIndicator } from '../../ui/account/QuotaIndicator'
import { LinkButton } from '../../ui/actions/LinkButton'
import { Logo } from '../../ui/brand/Logo'
import { headerState, quotaLine, type Session } from '../session/session'
import styles from './SiteHeader.module.css'
import { ACCOUNT_PATH, GALLERY_PATH } from './site-links'

const TEXT = {
  home: 'Codebase City, home',
  gallery: 'Gallery',
  signIn: 'Sign in with GitHub',
}

interface SiteHeaderProps {
  session: Session | null
  signInHref: string
  onSignOut: (login: string) => void
}

// Common to every public page.
export function SiteHeader({ session, signInHref, onSignOut }: SiteHeaderProps) {
  return (
    <header className={styles.header} data-signed-in={session ? '' : undefined}>
      <a href="/" className={styles.home} aria-label={TEXT.home}>
        <Logo variant="full" size={36} className={styles.full} />
        <Logo variant="mark" size={36} className={styles.mark} />
      </a>
      <nav className={styles.nav}>
        <a href={GALLERY_PATH} className={styles.link}>
          {TEXT.gallery}
        </a>
      </nav>
      <div className={styles.end}>
        {session ? (
          <>
            {/* A blocked account has no quota chip anywhere. */}
            {headerState(session) !== 'in-blocked' && (
              <span className={styles.quota}>
                <QuotaIndicator
                  variant="chip"
                  left={session.quota.left}
                  limit={session.quota.limit}
                />
              </span>
            )}
            <AccountMenu
              login={session.login}
              avatarSrc={session.avatarUrl ?? undefined}
              quota={quotaLine(session)}
              accountHref={ACCOUNT_PATH}
              onSignOut={() => onSignOut(session.login)}
            />
          </>
        ) : (
          <LinkButton variant="github" icon="github" href={signInHref} data-sign-in="">
            {TEXT.signIn}
          </LinkButton>
        )}
      </div>
    </header>
  )
}
