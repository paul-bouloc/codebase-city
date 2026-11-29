import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useState } from 'react'
import { useToast } from '../../ui/feedback/use-toast'
import { ADMIN_KEY } from '../session/use-session'
import {
  type AdminAnalysis,
  ANALYSES_KEY,
  type AnalysisAction,
  AnalysisMovedOnError,
  actOnAnalysis,
} from './analyses-api'
import { ACTION_FAILED, actedToast, movedOnToast } from './analyses-text'
import { CancelAnalysisDialog, type CancelPhase } from './CancelAnalysisDialog'

export interface AnalysisActionRequest {
  analysis: AdminAnalysis
  action: AnalysisAction
  // A dialog shows its own failure: no toast then.
  quietFailure?: boolean
}

/**
 * Cancels or retries an analysis: the lists are read again, with the navigation's count of
 * builds, and a toast says what changed. An analysis that moved on meanwhile is told apart from
 * a failure: nothing was done, and the list shows it as it is now.
 */
export function useAnalysisAction() {
  const client = useQueryClient()
  const toast = useToast()
  const refresh = () => {
    void client.invalidateQueries({ queryKey: [...ANALYSES_KEY, 'list'] })
    void client.invalidateQueries({ queryKey: [...ADMIN_KEY, 'me'] })
  }
  return useMutation({
    mutationFn: ({ analysis, action }: AnalysisActionRequest) => actOnAnalysis(analysis.id, action),
    onSuccess: (acted, { analysis }) => {
      refresh()
      toast.show({ tone: 'success', ...actedToast(analysis, acted) })
    },
    onError: (error, { action, quietFailure }) => {
      if (error instanceof AnalysisMovedOnError) {
        refresh()
        toast.show({ tone: 'info', ...movedOnToast(action) })
      } else if (!quietFailure) {
        toast.show({ tone: 'error', ...ACTION_FAILED })
      }
    },
  })
}

/**
 * The cancel of an analysis: `ask` opens the dialog, which stays open on a failure, with its Try
 * again, and closes once cancelled, or once the analysis turns out to have ended.
 */
export function useCancelDialog(now: Date): {
  ask: (analysis: AdminAnalysis) => void
  dialog: ReactNode
} {
  const cancel = useAnalysisAction()
  const [target, setTarget] = useState<AdminAnalysis | null>(null)
  const failed = cancel.isError && !(cancel.error instanceof AnalysisMovedOnError)
  const phase: CancelPhase = cancel.isPending ? 'cancelling' : failed ? 'failed' : 'asking'
  const dialog = target && (
    <CancelAnalysisDialog
      key={target.id}
      analysis={target}
      phase={phase}
      now={now}
      onCancel={() =>
        cancel.mutate(
          { analysis: target, action: 'cancel', quietFailure: true },
          {
            onSuccess: () => setTarget(null),
            onError: (error) => {
              if (error instanceof AnalysisMovedOnError) {
                setTarget(null)
              }
            },
          },
        )
      }
      onClose={() => setTarget(null)}
    />
  )
  return {
    ask: (analysis) => {
      cancel.reset()
      setTarget(analysis)
    },
    dialog,
  }
}
