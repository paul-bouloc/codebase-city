import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AnalysisResult } from '../../data/generated/AnalysisResult'
import { Icon } from '../../ui/brand/Icon'
import buildStyles from '../build/BuildPage.module.css'
import type { Quota } from '../build/panel-state'
import { fetchCity } from '../city/city-request'
import { fullName, type RepoName } from '../routes/repo-name'
import { pageTitle } from '../routes/use-page'
import { SESSION_KEY } from '../session/use-session'
import { GALLERY_PATH } from '../site/site-links'
import { loadProgressCity, ProgressFigure } from './ProgressFigure'
import { type CancelFailure, ProgressPanel } from './ProgressPanel'
import { figureCaption, figureVeiled, tabTitle } from './progress-messages'
import { progressView } from './progress-view'
import { useCountdown, useNow, usePacedView, useProgress } from './use-progress'

const TEXT = {
  back: 'Gallery',
  loading: 'Loading the build’s progress',
}

class CancelError extends Error {
  constructor(readonly kind: CancelFailure) {
    super(`cancel ${kind}`)
  }
}

// The city stays on show this long before the page becomes the city.
const OPENS_AFTER_S = 3

interface ProgressPageProps {
  name: RepoName
  analysisId: number
  quota: Quota | null
  launching: boolean
  // Try again, Build again.
  onBuild: () => void
  // The city is built: the page becomes it, from `result` if read already.
  onOpenCity: (result: AnalysisResult | null) => void
  // The analysis no longer exists: the page stops following it.
  onGone: () => void
  panelRef: RefObject<HTMLDivElement | null>
}

/** `/{owner}/{repo}` while its city is built: the steps live, and the city rising beside them. */
export function ProgressPage(props: ProgressPageProps) {
  const { name, analysisId, panelRef, onOpenCity, onGone } = props
  const { photo, live, reconnecting, gone } = useProgress(analysisId)
  useEffect(() => {
    if (gone) {
      onGone()
    }
  }, [gone, onGone])
  // The analysis's own view, then the one on screen: each step stays long enough to be seen.
  const actual = useMemo(() => photo && progressView(photo, live), [photo, live])
  const view = usePacedView(actual, live)
  const now = useNow(view?.resumesAt != null, 15_000)
  const client = useQueryClient()

  const cancel = useMutation({
    mutationFn: async () => {
      const response = await fetch(`/api/analyses/${analysisId}/cancel`, {
        method: 'POST',
        headers: { Accept: 'application/json' },
      }).catch(() => null)
      // Started meanwhile (409): the stream already says so.
      if (response && (response.ok || response.status === 409)) {
        return
      }
      throw new CancelError(response?.status === 401 ? 'expired' : 'failed')
    },
    // The stream tells how it ended; the quota line is read again.
    onSettled: () => client.invalidateQueries({ queryKey: SESSION_KEY }),
  })

  // What the build takes is known once the repository is downloaded, and given back if it
  // fails: the quota line is read again each time, so it never says more is left than is.
  const spent = photo?.cost == null ? null : `${photo.cost} ${photo.refunded}`
  useEffect(() => {
    if (spent !== null) {
      void client.invalidateQueries({ queryKey: SESSION_KEY })
    }
  }, [spent, client])

  // three.js comes ahead of the city, from the third stage on.
  const stage = actual?.stage
  useEffect(() => {
    if (stage === 'first' || stage === 'full' || stage === 'city') {
      loadProgressCity().catch(() => {})
    }
  }, [stage])

  // Once done, the city is read here, apart from the page's query: the page would become it at
  // once, and the city is to show in the figure first.
  const done = photo?.state === 'done'
  const [city, setCity] = useState<AnalysisResult | null>(null)
  const [cityShown, setCityShown] = useState(false)
  useEffect(() => {
    if (!done) {
      return
    }
    const abort = new AbortController()
    fetchCity(name, abort.signal)
      .then((answer) => {
        if (answer.kind === 'city') {
          setCity(answer.result)
        } else {
          setCityShown(true)
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) {
          setCityShown(true)
        }
      })
    return () => abort.abort()
  }, [done, name])
  const open = useCallback(() => onOpenCity(city), [onOpenCity, city])
  const showCity = useCallback(() => setCityShown(true), [])
  // Not before the list has caught up with the end, the city drawn or not.
  const countdown = useCountdown(cityShown && view?.outcome === 'done', OPENS_AFTER_S, open)

  // The tab tells the step while the build runs, then the page's own title again.
  const tab = view && photo ? tabTitle(view, photo.repo) : null
  const title = pageTitle(fullName(name))
  useEffect(() => {
    document.title = tab ?? title
  }, [tab, title])
  useEffect(
    () => () => {
      document.title = title
    },
    [title],
  )

  // The focus follows the panel when the build ends, one way or another.
  const outcome = view?.outcome
  const seen = useRef(outcome)
  useEffect(() => {
    const before = seen.current
    seen.current = outcome
    const ended = outcome === 'done' || outcome === 'failed' || outcome === 'cancelled'
    if (ended && before !== undefined && before !== outcome) {
      panelRef.current?.focus({ preventScroll: true })
    }
  }, [outcome, panelRef])

  return (
    <div className={buildStyles.page}>
      <div className={buildStyles.column} aria-busy={!view}>
        <a className={buildStyles.back} href={GALLERY_PATH}>
          <Icon name="arrow-left" size={16} />
          {TEXT.back}
        </a>
        {photo && view ? (
          <ProgressPanel
            photo={photo}
            view={view}
            reconnecting={reconnecting}
            now={now}
            quota={props.quota}
            cancelling={cancel.isPending}
            cancelFailure={cancel.error instanceof CancelError ? cancel.error.kind : null}
            launching={props.launching}
            countdown={countdown}
            onCancel={() => cancel.mutate()}
            onBuild={props.onBuild}
            onOpen={open}
            panelRef={panelRef}
          />
        ) : (
          <span role="status" className="visually-hidden">
            {TEXT.loading}
          </span>
        )}
      </div>
      <ProgressFigure
        stage={view?.stage ?? 'sea'}
        caption={
          view && photo
            ? figureCaption(
                view,
                photo.repo,
                reconnecting,
                city && { buildings: city.files.dir.length, islands: city.islands.dir.length },
              )
            : { tone: 'running', text: 'Open sea, waiting for the builder' }
        }
        veiled={view ? figureVeiled(view, reconnecting) : false}
        city={city}
        onCityShown={showCity}
      />
    </div>
  )
}
