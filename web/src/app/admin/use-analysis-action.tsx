import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useEffect, useState } from 'react'
import { useToast } from '../../ui/feedback/use-toast'
import { ADMIN_KEY } from '../session/use-session'
import {
  type AdminAnalysis,
  ANALYSES_KEY,
  type AnalysisAction,
  actOnAnalysis,
} from './analyses-api'
import { actedToast, failedToast, NOTHING_TO_CANCEL } from './analyses-text'
import { CancelAnalysisDialog, type CancelPhase } from './CancelAnalysisDialog'

export interface AnalysisActionRequest {
  analysis: AdminAnalysis
  action: AnalysisAction
  // A dialog shows its own failure: no toast then.
  quietFailure?: boolean
}

/**
 * Cancels or retries an analysis: the lists and pages of analyses are read again, with the navigation's count of
 * builds, and a toast says what changed. A failure that ends the attempt (the analysis moved on,
 * is gone, or its launcher is blocked) reads the list again too, with a neutral toast.
 */
export function useAnalysisAction() {
  const client = useQueryClient()
  const toast = useToast()
  const refresh = () => {
    // The lists and the pages of analyses.
    void client.invalidateQueries({ queryKey: ANALYSES_KEY })
    void client.invalidateQueries({ queryKey: [...ADMIN_KEY, 'me'] })
  }
  return useMutation({
    mutationFn: ({ analysis, action }: AnalysisActionRequest) => actOnAnalysis(analysis.id, action),
    onSuccess: (acted, { analysis }) => {
      refresh()
      toast.show(actedToast(analysis, acted))
    },
    onError: (error, { analysis, action, quietFailure }) => {
      const failed = failedToast(error, action, analysis, quietFailure ?? false)
      if (failed.ends) {
        refresh()
      }
      if (failed.toast) {
        toast.show(failed.toast)
      }
    },
  })
}

function cancellable(analysis: Pick<AdminAnalysis, 'state'>): boolean {
  return analysis.state === 'queued' || analysis.state === 'building'
}

/**
 * The cancel of an analysis: `ask` opens the dialog, which stays open on a failure, with its Try
 * again, and closes once cancelled, or once the attempt ends otherwise. The dialog follows the row
 * as the list is read again (`rows`): one that ended meanwhile closes it, as a neutral toast says.
 */
export function useCancelDialog(
  now: Date,
  rows: readonly AdminAnalysis[] | undefined,
): { ask: (analysis: AdminAnalysis) => void; open: boolean; dialog: ReactNode } {
  const cancel = useAnalysisAction()
  const toast = useToast()
  const [target, setTarget] = useState<AdminAnalysis | null>(null)
  const live = (target && rows?.find((row) => row.id === target.id)) ?? target
  const ended = live !== null && !cancellable(live)
  useEffect(() => {
    if (ended && !cancel.isPending) {
      setTarget(null)
      toast.show(NOTHING_TO_CANCEL)
    }
  }, [ended, cancel.isPending, toast])
  const failed =
    cancel.isError && !failedToast(cancel.error, 'cancel', live ?? { launcher: null }, true).ends
  const phase: CancelPhase = cancel.isPending ? 'cancelling' : failed ? 'failed' : 'asking'
  const dialog = live && !ended && (
    <CancelAnalysisDialog
      key={live.id}
      analysis={live}
      phase={phase}
      now={now}
      onCancel={() =>
        cancel.mutate(
          { analysis: live, action: 'cancel', quietFailure: true },
          {
            onSuccess: () => setTarget(null),
            onError: (error) => {
              if (failedToast(error, 'cancel', live, true).ends) {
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
    open: target !== null,
    dialog,
  }
}
