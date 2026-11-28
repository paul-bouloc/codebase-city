import type { ReactNode, Ref } from 'react'
import { filledSegments, QUOTA_SEGMENTS } from '../../ui/account/quota'
import { Button } from '../../ui/actions/Button'
import { ExternalLink } from '../../ui/actions/ExternalLink'
import { LinkButton } from '../../ui/actions/LinkButton'
import { Icon } from '../../ui/brand/Icon'
import type { IconName } from '../../ui/brand/icons'
import { Badge } from '../../ui/display/Badge'
import { type AlertTone, InlineAlert } from '../../ui/feedback/InlineAlert'
import { LiveRegion } from '../../ui/feedback/LiveRegion'
import { resetTime } from '../session/session'
import { ISSUES_URL } from '../site/project-links'
import styles from './BuildPanel.module.css'
import { backAround, otherBuildAt, timeAgo } from './build-text'
import type { PanelState, Quota } from './panel-state'

const TEXT = {
  cost: 'Building this city uses 1 analysis.',
  costNote: 'Large repositories may use more.',
  quota: (left: number, limit: number) => `${left} of ${limit} analyses left today`,
  resets: (time: string) => `Resets at ${time}`,
  build: 'Build the city',
  building: 'Starting…',
  signIn: 'Sign in with GitHub to build it',
  signInNote:
    'Building a city takes some computing, so we ask you to sign in. Viewing cities is always free.',
  home: 'Back to the home page',
  viewOnGithub: 'View on GitHub',
  quotaTitle: (time: string) => `You’ve used today’s analyses. They reset at ${time}.`,
  quotaBody: 'Cities that already exist still open without using one.',
  siteLimitTitle: 'Codebase City has reached today’s limit. Come back tomorrow.',
  siteLimitBody:
    'This is a shared daily budget for the whole site. Your own analyses are untouched.',
  blockedTitle: 'Your account can’t build cities.',
  contact: 'Contact us on GitHub',
  expiredTitle: 'Your session expired.',
  expiredBody:
    'Sign in again to build this city. You’ll come back to this page and the build starts right away.',
  signInAgain: 'Sign in with GitHub',
  ownTitle: 'You already have a city being built.',
  ownBody: (at: string) =>
    `One build at a time per account. ${at}; this one can start as soon as it’s done.`,
  ownAction: (repo: string) => `See ${repo}’s progress`,
  runningTitle: 'This city is already being built.',
  runningBody: (ago: string) =>
    `Someone started it ${ago}. Follow the same progress: it won’t use one of your analyses.`,
  watch: 'Watch the progress',
  maintenanceTitle: 'Building is paused for maintenance.',
  maintenanceBody: (time: string | null) =>
    time
      ? `We expect to be back around ${time}. Existing cities are still open.`
      : 'We’ll be back shortly.',
  emptyTitle: 'This repository is empty.',
  emptyBody: 'Its default branch has no files yet, so there is nothing to build. Nothing was used.',
  githubTitle: 'We can’t reach GitHub right now.',
  githubBody:
    'We need GitHub to check this repository before building. Nothing was used; try again in a minute.',
  progressTitle: 'This city is being built.',
  progressBody: 'Come back in a minute: the city opens here once it’s done.',
  loadTitle: 'We couldn’t load this repository.',
  failedTitle: 'We couldn’t start the build.',
  failedBody: 'Nothing was used. Try again in a moment.',
  tryAgain: 'Try again',
}

export interface BuildPanelProps {
  state: PanelState
  // As GitHub spells it.
  repo: string
  githubUrl: string
  // The click on Build the city is on its way.
  launching: boolean
  // The server is asked again about the repository.
  refreshing: boolean
  now: Date
  onBuild: () => void
  onSignIn: () => void
  // After a refused launch: sign in again, then build on the way back.
  onSignInAgain: () => void
  // Ask the server again: GitHub came back, or someone else's build to follow.
  onRefresh: () => void
  panelRef?: Ref<HTMLDivElement>
}

interface Refusal {
  tone: AlertTone
  icon?: IconName
  title: string
  body?: string
  action: ReactNode
}

/** What to do on the Build page: build, sign in, or why not and what works instead. */
export function BuildPanel(props: BuildPanelProps) {
  const { state, panelRef } = props
  const showsCost =
    state.kind === 'ready' ||
    state.kind === 'signed-out' ||
    state.kind === 'quota-exhausted' ||
    state.kind === 'expired'
  const quota = state.kind === 'ready' || state.kind === 'quota-exhausted' ? state.quota : null
  const refusal = refusalOf(props)
  return (
    <div ref={panelRef} tabIndex={-1} className={styles.panel}>
      {showsCost && (
        <div className={styles.cost}>
          <span className={styles.costIcon}>
            <Icon name="buildings" size={20} />
          </span>
          <span className={styles.costText}>
            <span className={styles.costTitle}>{TEXT.cost}</span>
            <span className={styles.costNote}>{TEXT.costNote}</span>
          </span>
        </div>
      )}
      {quota && <QuotaRow quota={quota} />}
      <LiveRegion className={styles.alertRegion}>
        {refusal && (
          <InlineAlert tone={refusal.tone} icon={refusal.icon} title={refusal.title}>
            {refusal.body}
          </InlineAlert>
        )}
      </LiveRegion>
      {state.kind === 'in-progress' && (
        <div className={styles.progress}>
          <Badge kind="status" status={state.queued ? 'queued' : 'building'} />
          <span className={styles.costText}>
            <span className={styles.costTitle}>{TEXT.progressTitle}</span>
            <span className={styles.costNote}>{TEXT.progressBody}</span>
          </span>
        </div>
      )}
      {state.kind === 'ready' && (
        <Button
          variant="primary"
          size="lg"
          className={styles.main}
          loading={props.launching}
          loadingLabel={TEXT.building}
          onClick={props.onBuild}
        >
          {TEXT.build}
          <Icon name="arrow-right" size={18} />
        </Button>
      )}
      {state.kind === 'signed-out' && (
        <>
          <Button
            variant="github"
            size="lg"
            icon="github"
            className={styles.main}
            onClick={props.onSignIn}
            data-sign-in
          >
            {TEXT.signIn}
          </Button>
          <p className={styles.note}>{TEXT.signInNote}</p>
        </>
      )}
      {refusal && <div className={styles.actions}>{refusal.action}</div>}
    </div>
  )
}

function QuotaRow({ quota }: { quota: Quota }) {
  const { left, limit, resetsAt } = quota
  const filled = filledSegments(left, limit)
  const label = TEXT.quota(Math.max(0, left), limit)
  return (
    <div className={left <= 0 ? `${styles.quota} ${styles.exhausted}` : styles.quota}>
      <span className={styles.quotaText}>
        <span className={styles.quotaTitle}>{label}</span>
        <span className={styles.quotaNote}>{TEXT.resets(resetTime(resetsAt))}</span>
      </span>
      <span role="img" aria-label={label} className={styles.segments}>
        {Array.from({ length: QUOTA_SEGMENTS }, (_, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the segments never move
          <span key={index} className={index < filled ? styles.filled : styles.empty} />
        ))}
      </span>
    </div>
  )
}

function homeLink(): ReactNode {
  return <LinkButton href="/">{TEXT.home}</LinkButton>
}

function refusalOf(props: BuildPanelProps): Refusal | null {
  const { state } = props
  switch (state.kind) {
    case 'ready':
    case 'signed-out':
    case 'in-progress':
      return null
    case 'quota-exhausted':
      return {
        tone: 'warning',
        title: TEXT.quotaTitle(resetTime(state.quota.resetsAt)),
        body: TEXT.quotaBody,
        action: homeLink(),
      }
    case 'site-limit':
      return {
        tone: 'warning',
        title: TEXT.siteLimitTitle,
        body: TEXT.siteLimitBody,
        action: homeLink(),
      }
    case 'blocked':
      return {
        tone: 'error',
        title: TEXT.blockedTitle,
        action: <LinkButton href={ISSUES_URL}>{TEXT.contact}</LinkButton>,
      }
    case 'expired':
      return {
        tone: 'warning',
        title: TEXT.expiredTitle,
        body: TEXT.expiredBody,
        action: (
          <Button variant="github" icon="github" onClick={props.onSignInAgain} data-sign-in>
            {TEXT.signInAgain}
          </Button>
        ),
      }
    case 'own-build':
      return {
        tone: 'info',
        title: TEXT.ownTitle,
        body: TEXT.ownBody(otherBuildAt(state.repo, state.stage)),
        action: (
          <LinkButton variant="primary" href={`/${state.repo}`}>
            {TEXT.ownAction(state.repo)}
          </LinkButton>
        ),
      }
    case 'being-built':
      return {
        tone: 'info',
        title: TEXT.runningTitle,
        body: TEXT.runningBody(timeAgo(state.startedAt, props.now)),
        action: (
          <Button variant="primary" loading={props.refreshing} onClick={props.onRefresh}>
            {TEXT.watch}
          </Button>
        ),
      }
    case 'maintenance':
      return {
        tone: 'info',
        icon: 'wrench',
        title: TEXT.maintenanceTitle,
        body: TEXT.maintenanceBody(state.until && backAround(state.until, props.now)),
        action: homeLink(),
      }
    case 'empty':
      return {
        tone: 'info',
        title: TEXT.emptyTitle,
        body: TEXT.emptyBody,
        action: (
          <>
            {homeLink()}
            <ExternalLink className={styles.link} href={props.githubUrl}>
              {TEXT.viewOnGithub}
            </ExternalLink>
          </>
        ),
      }
    case 'github-down':
      return {
        tone: 'warning',
        title: TEXT.githubTitle,
        body: TEXT.githubBody,
        action: (
          <Button variant="primary" loading={props.refreshing} onClick={props.onRefresh}>
            {TEXT.tryAgain}
          </Button>
        ),
      }
    case 'load-failed':
      return {
        tone: 'error',
        title: TEXT.loadTitle,
        body: TEXT.failedBody,
        action: (
          <Button variant="primary" loading={props.refreshing} onClick={props.onRefresh}>
            {TEXT.tryAgain}
          </Button>
        ),
      }
    case 'failed':
      return {
        tone: 'error',
        title: TEXT.failedTitle,
        body: TEXT.failedBody,
        action: (
          <Button variant="primary" loading={props.launching} onClick={props.onBuild}>
            {TEXT.tryAgain}
          </Button>
        ),
      }
  }
}
