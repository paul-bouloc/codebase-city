import { useRef } from 'react'
import { Button } from '../../ui/actions/Button'
import { Dialog } from '../../ui/feedback/Dialog'
import { InlineAlert } from '../../ui/feedback/InlineAlert'
import { LiveRegion } from '../../ui/feedback/LiveRegion'
import type { AdminAnalysis } from './analyses-api'
import { cancelText } from './analyses-text'

const TEXT = {
  title: 'Cancel this analysis?',
  keepRunning: 'Keep running',
  keepWaiting: 'Keep in line',
  cancel: 'Cancel and refund',
  cancelling: 'Cancelling…',
  tryAgain: 'Try again',
  failedTitle: 'The analysis couldn’t be cancelled.',
  failedBody: 'Nothing was changed. Try again in a moment.',
}

/** Where the cancel stands: `asking` until confirmed, then the server's answer. */
export type CancelPhase = 'asking' | 'cancelling' | 'failed'

interface CancelAnalysisDialogProps {
  analysis: Pick<AdminAnalysis, 'repo' | 'launcher' | 'state' | 'stage' | 'startedAt' | 'charged'>
  phase: CancelPhase
  now: Date
  onCancel: () => void
  // Ignored while the cancel is under way.
  onClose: () => void
}

/** Cancelling an analysis that waits or builds: the focus starts on the way out. */
export function CancelAnalysisDialog({
  analysis,
  phase,
  now,
  onCancel,
  onClose,
}: CancelAnalysisDialogProps) {
  const keep = useRef<HTMLButtonElement>(null)
  const cancelling = phase === 'cancelling'
  const close = () => {
    if (!cancelling) {
      onClose()
    }
  }
  return (
    <Dialog
      open
      onClose={close}
      title={TEXT.title}
      initialFocus={keep}
      actions={
        <>
          <Button ref={keep} onClick={close} disabled={cancelling}>
            {analysis.state === 'building' ? TEXT.keepRunning : TEXT.keepWaiting}
          </Button>
          <Button
            variant="danger"
            loading={cancelling}
            loadingLabel={TEXT.cancelling}
            onClick={onCancel}
          >
            {phase === 'failed' ? TEXT.tryAgain : TEXT.cancel}
          </Button>
        </>
      }
    >
      <p>{cancelText(analysis, now)}</p>
      <LiveRegion>
        {phase === 'failed' && (
          <InlineAlert tone="error" title={TEXT.failedTitle}>
            {TEXT.failedBody}
          </InlineAlert>
        )}
      </LiveRegion>
    </Dialog>
  )
}
