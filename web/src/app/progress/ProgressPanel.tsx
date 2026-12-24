import type { Ref } from 'react'
import { Button } from '../../ui/actions/Button'
import { ExternalLink } from '../../ui/actions/ExternalLink'
import { LinkButton } from '../../ui/actions/LinkButton'
import { Icon } from '../../ui/brand/Icon'
import { AnalysisProgress } from '../../ui/feedback/AnalysisProgress'
import type { BuildStep } from '../../ui/feedback/analysis-steps'
import { InlineAlert } from '../../ui/feedback/InlineAlert'
import { LiveRegion } from '../../ui/feedback/LiveRegion'
import type { Quota } from '../build/panel-state'
import { ISSUES_URL } from '../site/project-links'
import { GALLERY_PATH } from '../site/site-links'
import styles from './ProgressPanel.module.css'
import type { Photo } from './photo'
import { type FailureAction, failureMessage } from './progress-messages'
import { minutesUntil } from './progress-text'
import type { ProgressView } from './progress-view'

const TEXT = {
  leave:
    'You can leave this page, the city will keep building. It will be in My account and in the gallery.',
  cancel: 'Cancel and get your analysis back',
  cancelling: 'Cancelling…',
  cancelFailed: 'We couldn’t cancel the build.',
  cancelFailedBody: 'It stays in line. Try again in a moment.',
  cancelExpired: 'Your session expired.',
  cancelExpiredBody: 'Sign in again to cancel this build. It stays in line meanwhile.',
  reconnecting: 'Reconnecting…',
  reconnectingBody: 'The build goes on on our side; progress will catch up.',
  rateLimit: 'GitHub’s rate limit was reached.',
  rateLimitBody: (minutes: number) =>
    `We resume by ourselves in about ${minutes} min. Nothing to do, and nothing extra is used.`,
  tryAgain: 'Try again',
  gallery: 'Explore the gallery',
  githubStatus: 'GitHub status',
  openIssue: 'Open an issue',
  cancelledTitle: 'You cancelled the build.',
  cancelledBody: (quota: Quota | null) =>
    quota
      ? `Your analysis was given back: ${Math.max(0, quota.left)} of ${quota.limit} left today.`
      : 'Your analysis was given back.',
  cancelledElsewhere: 'This build was cancelled.',
  cancelledByAdmin: 'An administrator cancelled this build.',
  refunded: 'Your analysis was refunded.',
  largeCost: (units: number) =>
    `This repository is large: this city uses ${units.toLocaleString('en-US')} analyses.`,
  buildAgain: 'Build again',
  open: 'Open the city',
  opening: (seconds: number) => `Opening by itself in ${seconds} s`,
  started: (step: string) => `${step} started`,
  steps: {
    queued: 'Waiting in line',
    downloading: 'Downloading',
    reading: 'Reading files',
    parsing: 'Parsing',
    resolving: 'Resolving imports',
    mapping: 'Mapping the architecture',
    building: 'Building the city',
  } satisfies Record<BuildStep, string>,
}

const GITHUB_STATUS_URL = 'https://www.githubstatus.com'

// Why a cancel did not go through.
export type CancelFailure = 'expired' | 'failed'

export interface ProgressPanelProps {
  photo: Photo
  view: ProgressView
  reconnecting: boolean
  now: Date
  // The user's quota, for the line after a cancel.
  quota: Quota | null
  cancelling: boolean
  cancelFailure: CancelFailure | null
  launching: boolean
  // Seconds left before the city opens; none until the city is on screen.
  countdown: number | null
  onCancel: () => void
  // Try again, Build again: a new analysis.
  onBuild: () => void
  onOpen: () => void
  panelRef?: Ref<HTMLDivElement>
}

/** An analysis on its way: its steps live, then how it ended and what to do next. */
export function ProgressPanel(props: ProgressPanelProps) {
  const { photo, view, reconnecting, panelRef } = props
  // Only its launcher sees what it cost: the cancel and the refund are theirs.
  const launcher = photo.refunded !== null
  const running = view.outcome === 'running' || view.outcome === 'paused'
  const cancellable = launcher && photo.state === 'queued'
  return (
    <div ref={panelRef} tabIndex={-1} className={styles.panel}>
      <AnalysisProgress
        repo={photo.repo}
        step={view.step}
        outcome={reconnecting && running ? 'reconnecting' : view.outcome}
        meta={view.meta}
        detail={view.detail}
        progress={view.bar ?? undefined}
        stepAction={
          cancellable ? (
            <Button
              variant="secondary"
              loading={props.cancelling}
              loadingLabel={TEXT.cancelling}
              onClick={props.onCancel}
            >
              {TEXT.cancel}
            </Button>
          ) : undefined
        }
      >
        <div className={styles.footer}>
          <span role="status" className="visually-hidden">
            {running ? TEXT.started(TEXT.steps[view.step]) : ''}
          </span>
          <LiveRegion className={styles.region}>
            {cancellable && props.cancelFailure ? (
              <InlineAlert
                tone="error"
                title={props.cancelFailure === 'expired' ? TEXT.cancelExpired : TEXT.cancelFailed}
              >
                {props.cancelFailure === 'expired' ? TEXT.cancelExpiredBody : TEXT.cancelFailedBody}
              </InlineAlert>
            ) : reconnecting && running ? (
              <InlineAlert tone="warning" title={TEXT.reconnecting}>
                {TEXT.reconnectingBody}
              </InlineAlert>
            ) : view.resumesAt ? (
              <InlineAlert tone="warning" title={TEXT.rateLimit}>
                {TEXT.rateLimitBody(minutesUntil(view.resumesAt, props.now))}
              </InlineAlert>
            ) : null}
          </LiveRegion>
          {/* More than the 1 reserved: the real cost, known once the repository is downloaded. */}
          {launcher &&
            photo.cost !== null &&
            photo.cost > 1 &&
            (running || view.outcome === 'done') && (
              <p className={styles.note}>{TEXT.largeCost(photo.cost)}</p>
            )}
          <Ending {...props} launcher={launcher} />
          {running && <p className={styles.note}>{TEXT.leave}</p>}
        </div>
      </AnalysisProgress>
    </div>
  )
}

function galleryLink() {
  return <LinkButton href={GALLERY_PATH}>{TEXT.gallery}</LinkButton>
}

function Ending(props: ProgressPanelProps & { launcher: boolean }) {
  const { photo, view, launcher } = props
  if (view.outcome === 'done') {
    return (
      <div role="status" className={styles.done}>
        <Button variant="primary" size="lg" onClick={props.onOpen}>
          {TEXT.open}
          <Icon name="arrow-right" size={18} />
        </Button>
        {props.countdown !== null && (
          <span className={styles.countdown}>{TEXT.opening(props.countdown)}</span>
        )}
      </div>
    )
  }
  if (view.outcome === 'cancelled') {
    // Its launcher is told an administrator stopped it, without a reason; anyone else only that
    // it was cancelled.
    const byAdmin = launcher && photo.cancelledBy === 'admin'
    return (
      <>
        <div role="status">
          {byAdmin ? (
            <InlineAlert tone="info" title={TEXT.cancelledByAdmin}>
              {TEXT.refunded}
            </InlineAlert>
          ) : (
            <InlineAlert
              tone="info"
              title={launcher ? TEXT.cancelledTitle : TEXT.cancelledElsewhere}
            >
              {launcher ? TEXT.cancelledBody(props.quota) : undefined}
            </InlineAlert>
          )}
        </div>
        <div className={styles.actions}>
          {launcher && !byAdmin && (
            <Button variant="primary" loading={props.launching} onClick={props.onBuild}>
              {TEXT.buildAgain}
            </Button>
          )}
          {galleryLink()}
        </div>
      </>
    )
  }
  if (view.outcome === 'failed') {
    const message = failureMessage(photo)
    return (
      <>
        <div role="alert">
          <InlineAlert tone="error" title={message.title}>
            {message.body}
          </InlineAlert>
        </div>
        <div className={styles.actions}>
          {message.actions
            // A new build is its launcher's: anyone else would spend theirs, or be asked to sign in.
            .filter((action) => launcher || action !== 'try-again')
            .map((action) => (
              <FailureButton key={action} action={action} {...props} />
            ))}
          {!message.actions.includes('github-status') && galleryLink()}
        </div>
      </>
    )
  }
  return null
}

function FailureButton({ action, ...props }: ProgressPanelProps & { action: FailureAction }) {
  switch (action) {
    case 'try-again':
      return (
        <Button variant="primary" loading={props.launching} onClick={props.onBuild}>
          {TEXT.tryAgain}
        </Button>
      )
    case 'github-status':
      return (
        <ExternalLink className={styles.link} href={GITHUB_STATUS_URL}>
          {TEXT.githubStatus}
          <Icon name="external" size={14} />
        </ExternalLink>
      )
    case 'open-issue':
      return (
        <ExternalLink className={styles.link} href={`${ISSUES_URL}/new`}>
          {TEXT.openIssue}
          <Icon name="external" size={14} />
        </ExternalLink>
      )
  }
}
