import { useEffect, useRef, useState } from 'react'
import { keptLive, type Live, type Photo } from './photo'
import { advance, type Pace, pacedView, placeOf, STEP_MIN_MS } from './progress-pace'
import { ProgressStream } from './progress-stream'
import type { ProgressView } from './progress-view'

export interface Progress {
  // None until the first event.
  photo: Photo | null
  // The last figures seen: they stay once the analysis is over.
  live: Live | null
  reconnecting: boolean
  // The analysis no longer exists: there is nothing more to follow.
  gone: boolean
}

const NONE: Progress = { photo: null, live: null, reconnecting: false, gone: false }

// A 404 is the only answer that says the analysis is gone; anything else is tried again.
async function analysisExists(id: number): Promise<boolean> {
  const response = await fetch(`/api/analyses/${id}`, { headers: { Accept: 'application/json' } })
  return response.status !== 404
}

/** Follows an analysis live, from its first photo to its end. */
export function useProgress(id: number): Progress {
  const [progress, setProgress] = useState<Progress>(NONE)
  useEffect(() => {
    setProgress(NONE)
    const stream = new ProgressStream(
      `/api/analyses/${id}/events`,
      {
        onPhoto: (photo) =>
          setProgress((now) => ({ ...now, photo, live: keptLive(now.live, photo) })),
        onReconnecting: (reconnecting) => setProgress((now) => ({ ...now, reconnecting })),
        onEnd: () => setProgress((now) => ({ ...now, reconnecting: false })),
        onGone: () => setProgress((now) => ({ ...now, reconnecting: false, gone: true })),
      },
      () => analysisExists(id),
    )
    return stream.attach()
  }, [id])
  return progress
}

/** The time, again every `ms` while `ticking`. */
export function useNow(ticking: boolean, ms: number): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    if (!ticking) {
      return
    }
    setNow(new Date())
    const timer = setInterval(() => setNow(new Date()), ms)
    return () => clearInterval(timer)
  }, [ticking, ms])
  return now
}

/**
 * Counts down from `from` seconds once `running`, while the page is in sight: a hidden tab waits
 * for its return. Calls `onZero` once, at zero.
 */
export function useCountdown(running: boolean, from: number, onZero: () => void): number | null {
  const [left, setLeft] = useState<number | null>(null)
  const zero = useRef(onZero)
  zero.current = onZero
  useEffect(() => {
    if (!running) {
      setLeft(null)
      return
    }
    let count = from
    setLeft(count)
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') {
        return
      }
      count -= 1
      setLeft(count)
      if (count <= 0) {
        clearInterval(timer)
        zero.current()
      }
    }, 1000)
    return () => clearInterval(timer)
  }, [running, from])
  return left
}

/**
 * The view to show: every step stays on screen `STEP_MIN_MS` at least, a step the analysis went
 * past too soon included, and its ending waits for them. The first view shows at once.
 */
export function usePacedView(view: ProgressView | null, live: Live | null): ProgressView | null {
  const [pace, setPace] = useState<Pace | null>(null)
  useEffect(() => {
    if (!view) {
      return
    }
    const next = advance(pace, view, performance.now())
    if (next !== pace) {
      setPace(next)
      return
    }
    // Behind the analysis: the next place comes once this one has stayed long enough.
    if (pace && pace.place < placeOf(view)) {
      const timer = setTimeout(
        () => setPace((current) => current && advance(current, view, performance.now())),
        Math.max(0, pace.since + STEP_MIN_MS - performance.now()),
      )
      return () => clearTimeout(timer)
    }
  }, [view, pace])
  if (!view) {
    return null
  }
  return pacedView(view, live, pace?.place ?? placeOf(view))
}
