import type { ReactNode } from 'react'
import { Icon } from '../../ui/brand/Icon'
import type { IconName } from '../../ui/brand/icons'
import { pageTitle, usePageFocus, usePageTitle } from '../routes/use-page'
import { signInHref } from '../session/sign-in'
import { useSession } from '../session/use-session'
import { ISSUES_URL } from '../site/project-links'
import { SiteLayout } from '../site/SiteLayout'
import { ACCOUNT_PATH } from '../site/site-links'
import styles from './PrivacyPage.module.css'

// What the site keeps. Each sentence is a promise: it changes only with the product, and the date
// with it.
const TEXT = {
  tab: 'Privacy',
  eyebrow: 'Privacy',
  title: 'What we keep, and what we don’t',
  intro: 'Five points, about 30 seconds. Last updated Nov 28, 2026.',
}

interface Point {
  icon: IconName
  text: (accountHref: string) => ReactNode
}

function LinkTo({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className={styles.link} href={href}>
      {children}
    </a>
  )
}

const POINTS: Point[] = [
  {
    icon: 'user',
    text: () => (
      <>
        <strong>If you sign in</strong>, we keep your GitHub id, login and avatar URL, your sign-up
        and last visit dates, and the analyses you start (for the daily quota).{' '}
        <strong>Nothing else:</strong> no email, no GitHub token, no access to your repositories.
      </>
    ),
  },
  {
    icon: 'buildings',
    text: () => (
      <>
        <strong>About repositories</strong>, we keep the analysis results of public repositories:
        their structure (folder, file and function names, imports) and the comment at the top of
        each file, not the rest of their code. The code shown in file panels is fetched by your
        browser straight from GitHub. We count how many people open each city, once per day, without
        storing who they are.
      </>
    ),
  },
  {
    icon: 'cookie',
    text: () => (
      <>
        <strong>Cookies:</strong> one session cookie when you are signed in, and a short-lived one
        while you sign in. No tracking, no analytics.
      </>
    ),
  },
  {
    icon: 'trash',
    text: (accountHref) => (
      <>
        <strong>Delete everything</strong> with{' '}
        <LinkTo href={accountHref}>Delete my account</LinkTo> in{' '}
        <LinkTo href={accountHref}>My account</LinkTo>.
      </>
    ),
  },
  {
    icon: 'server',
    text: () => (
      <>
        <strong>Hosted on Railway.</strong> Questions:{' '}
        <LinkTo href={ISSUES_URL}>open an issue on the project’s GitHub</LinkTo>.
      </>
    ),
  },
]

// `/privacy`: open to everyone, signed in or not.
export function PrivacyPage() {
  usePageTitle(pageTitle(TEXT.tab))
  const heading = usePageFocus<HTMLHeadingElement>()
  // Signed out, the account page only leads home: the links sign in first, then open it.
  const signedIn = useSession() !== null
  const accountHref = signedIn
    ? ACCOUNT_PATH
    : signInHref({ pathname: ACCOUNT_PATH, search: '', hash: '' })
  return (
    <SiteLayout>
      <div className={styles.page}>
        <p className={styles.eyebrow}>{TEXT.eyebrow}</p>
        <h1 ref={heading} tabIndex={-1} className={styles.title}>
          {TEXT.title}
        </h1>
        <p className={styles.intro}>{TEXT.intro}</p>
        <PrivacyPoints accountHref={accountHref} />
      </div>
    </SiteLayout>
  )
}

export function PrivacyPoints({ accountHref }: { accountHref: string }) {
  return (
    <ul className={styles.points}>
      {POINTS.map((point) => (
        <li key={point.icon} className={styles.point}>
          <span className={styles.tile} aria-hidden="true">
            <Icon name={point.icon} size={24} />
          </span>
          <p className={styles.text}>{point.text(accountHref)}</p>
        </li>
      ))}
    </ul>
  )
}
