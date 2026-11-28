import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { Button } from '../../ui/actions/Button'
import { InlineAlert } from '../../ui/feedback/InlineAlert'
import { LiveRegion } from '../../ui/feedback/LiveRegion'
import { Skeleton } from '../../ui/feedback/Skeleton'
import { pageTitle, usePageFocus, usePageTitle } from '../routes/use-page'
import type { Session } from '../session/session'
import { signInHref } from '../session/sign-in'
import { useForgetSession, useSessionAnswer, useStopSessionReads } from '../session/use-session'
import { SiteLayout } from '../site/SiteLayout'
import { ACCOUNT_PATH } from '../site/site-links'
import { ProfileCard, QuotaCard } from './AccountCards'
import styles from './AccountPage.module.css'
import { type DeletePhase, leavesForHome } from './account-text'
import { DeleteDialog } from './DeleteDialog'
import { deleteAccount } from './delete-account'
import { MyAnalyses } from './MyAnalyses'

const TEXT = {
  tab: 'My account',
  title: 'My account',
  loading: 'Loading your account',
  failedTitle: 'We couldn’t load your account.',
  failedBody: 'Try again in a moment.',
  tryAgain: 'Try again',
  deleteTitle: 'Delete my account',
  deleteBody:
    'Removes your GitHub connection and your history. Cities you built stay in the gallery.',
  deleteButton: 'Delete my account…',
}

// `/account`: who is signed in, what is left today, and deleting the account. Signed out, it goes
// home; links to it from signed-out pages sign in first.
export function AccountPage() {
  usePageTitle(pageTitle(TEXT.tab))
  const heading = usePageFocus<HTMLHeadingElement>()
  const answer = useSessionAnswer()
  const navigate = useNavigate()
  const forget = useForgetSession()
  const stopSessionReads = useStopSessionReads()
  // Deleted: the page stays as it was under the dialog's last words, signed out.
  const [deleted, setDeleted] = useState<Session | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  // A new dialog at each opening: nothing typed before shows again, not even for a frame.
  const [openings, setOpenings] = useState(0)
  const [phase, setPhase] = useState<DeletePhase>('asking')

  const goHome = leavesForHome(answer.kind === 'signed-out', phase)
  useEffect(() => {
    if (goHome) {
      void navigate('/', { replace: true })
    }
  }, [goHome, navigate])

  const session = deleted ?? (answer.kind === 'signed-in' ? answer.session : null)

  const remove = async () => {
    if (!session) {
      return
    }
    setPhase('deleting')
    // A session read answering meanwhile must not bring the account back into the cache.
    await stopSessionReads()
    const outcome = await deleteAccount()
    switch (outcome) {
      case 'deleted':
        setDeleted(session)
        setPhase('done')
        await forget()
        return
      case 'signed-out':
        // The session ended meanwhile: sign in again, then come back here.
        window.location.assign(signInHref({ pathname: ACCOUNT_PATH, search: '', hash: '' }))
        return
      case 'failed':
        setPhase('failed')
    }
  }

  const close = () => {
    if (phase === 'done') {
      void navigate('/', { replace: true })
      return
    }
    setDialogOpen(false)
    setPhase('asking')
  }

  return (
    <SiteLayout>
      <div className={styles.page} aria-busy={!session && answer.kind !== 'failed'}>
        <h1 ref={heading} tabIndex={-1} className={styles.title}>
          {TEXT.title}
        </h1>
        <LiveRegion>
          {answer.kind === 'failed' && !session && (
            <InlineAlert
              tone="error"
              title={TEXT.failedTitle}
              action={
                <Button variant="primary" loading={answer.retrying} onClick={answer.retry}>
                  {TEXT.tryAgain}
                </Button>
              }
            >
              {TEXT.failedBody}
            </InlineAlert>
          )}
        </LiveRegion>
        {session ? (
          <>
            <div className={styles.cards}>
              <ProfileCard session={session} />
              <QuotaCard session={session} />
            </div>
            <MyAnalyses
              login={session.login}
              onOpenFailed={(href, state) => void navigate(href, { state })}
            />
            <DeleteZone
              onOpen={() => {
                setOpenings((count) => count + 1)
                setDialogOpen(true)
              }}
            />
            <DeleteDialog
              key={openings}
              open={dialogOpen}
              login={session.login}
              phase={phase}
              onDelete={() => void remove()}
              onClose={close}
            />
          </>
        ) : (
          answer.kind !== 'failed' && <CardSkeletons />
        )}
      </div>
    </SiteLayout>
  )
}

export function DeleteZone({ onOpen }: { onOpen: () => void }) {
  return (
    <section aria-labelledby="delete-account" className={styles.zone}>
      <div className={styles.zoneText}>
        <h2 id="delete-account" className={styles.zoneTitle}>
          {TEXT.deleteTitle}
        </h2>
        <p className={styles.zoneBody}>{TEXT.deleteBody}</p>
      </div>
      <Button variant="dangerQuiet" className={styles.zoneButton} onClick={onOpen}>
        {TEXT.deleteButton}
      </Button>
    </section>
  )
}

function CardSkeletons() {
  return (
    <div className={styles.cards}>
      <div className={styles.skeleton} aria-hidden="true">
        <Skeleton width="72px" height="72px" />
        <span className={styles.skeletonLines}>
          <Skeleton width="50%" height="20px" />
          <Skeleton width="80%" height="14px" />
        </span>
      </div>
      <div className={styles.skeleton} aria-hidden="true">
        <span className={styles.skeletonLines}>
          <Skeleton width="30%" height="12px" />
          <Skeleton width="70%" height="32px" />
          <Skeleton width="100%" height="8px" />
        </span>
      </div>
      <span role="status" className="visually-hidden">
        {TEXT.loading}
      </span>
    </div>
  )
}
