import { Avatar } from '../../ui/account/Avatar'
import { filledSegments, QUOTA_SEGMENTS } from '../../ui/account/quota'
import { ExternalLink } from '../../ui/actions/ExternalLink'
import { Icon } from '../../ui/brand/Icon'
import { resetTime, type Session } from '../session/session'
import { ISSUES_URL } from '../site/project-links'
import styles from './AccountCards.module.css'
import { memberSinceDate } from './account-text'

const TEXT = {
  profile: 'Profile',
  member: (date: string) => `Signed in with GitHub · member since ${date}`,
  githubProfile: 'GitHub profile',
  quota: 'Today’s quota',
  today: 'Today',
  left: (limit: number, time: string) => `of ${limit} analyses left · resets at ${time}`,
  meter: 'Analyses left today',
  exhausted: (time: string) => `You can still open every city. Building resumes at ${time}.`,
  blocked: 'Your account can’t build cities.',
  contact: 'Contact us on GitHub',
}

interface CardProps {
  session: Session
  // For tests; the browser's own otherwise.
  timeZone?: string
}

/** Who is signed in: avatar, login, since when, and their GitHub profile. */
export function ProfileCard({ session, timeZone }: CardProps) {
  return (
    <section aria-label={TEXT.profile} className={`${styles.card} ${styles.profile}`}>
      <Avatar login={session.login} src={session.avatarUrl ?? undefined} size={72} />
      <div className={styles.who}>
        <span className={styles.login}>{session.login}</span>
        <span className={styles.member}>
          {TEXT.member(memberSinceDate(session.memberSince, timeZone))}
        </span>
        <ExternalLink className={styles.link} href={`https://github.com/${session.login}`}>
          {TEXT.githubProfile}
          <Icon name="external" size={14} />
        </ExternalLink>
      </div>
    </section>
  )
}

/** What is left today, or, for a blocked account, only that it can't build. */
export function QuotaCard({ session, timeZone }: CardProps) {
  if (session.blocked) {
    return (
      <section aria-label={TEXT.quota} className={`${styles.card} ${styles.blocked}`}>
        <span className={styles.blockedTitle}>
          <Icon name="alert-circle" size={20} />
          {TEXT.blocked}
        </span>
        <a className={styles.link} href={ISSUES_URL}>
          {TEXT.contact}
        </a>
      </section>
    )
  }
  const { left, limit, resetsAt } = session.quota
  const time = resetTime(resetsAt, timeZone)
  const filled = filledSegments(left, limit)
  const exhausted = left <= 0
  return (
    <section
      aria-label={TEXT.quota}
      className={`${styles.card} ${styles.quota} ${exhausted ? styles.exhausted : ''}`}
    >
      <span className={styles.today}>{TEXT.today}</span>
      <span className={styles.count}>
        <span className={styles.number}>{Math.max(0, left)}</span>
        <span className={styles.of}>{TEXT.left(limit, time)}</span>
      </span>
      {/* A native meter for assistive tech; the drawn segments are only a picture of it. */}
      <meter
        className="visually-hidden"
        aria-label={TEXT.meter}
        min={0}
        max={limit}
        value={Math.max(0, left)}
      />
      <span className={styles.segments} aria-hidden="true">
        {Array.from({ length: QUOTA_SEGMENTS }, (_, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the segments never move
          <span key={index} className={index < filled ? styles.filled : styles.empty} />
        ))}
      </span>
      {exhausted && <span className={styles.note}>{TEXT.exhausted(time)}</span>}
    </section>
  )
}
