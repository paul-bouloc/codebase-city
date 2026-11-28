import { Component, lazy, type ReactNode, Suspense } from 'react'
import type { AnalysisResult } from '../../data/generated/AnalysisResult'
import { Glass } from '../../screen/parts/Glass'
import { ChartSea } from '../site/ChartSea'
import styles from './ProgressFigure.module.css'
import type { FigureCaption } from './progress-messages'
import type { FigureStage } from './progress-view'

/** Loads three.js and the city view: from Resolving imports on, ahead of the city. */
export const loadProgressCity = () => import('./ProgressCity')
const ProgressCity = lazy(async () => ({ default: (await loadProgressCity()).ProgressCity }))

// The example city rising, captured by the development page (`?stage=`).
const CAPTURES = ['islands', 'first', 'full'] as const
type Capture = (typeof CAPTURES)[number]

function captureOf(stage: FigureStage): Capture | null {
  return stage === 'sea' ? null : stage === 'city' ? 'full' : stage
}

interface ProgressFigureProps {
  stage: FigureStage
  caption: FigureCaption
  veiled: boolean
  // The city once built and read; the full example city shows until then.
  city: AnalysisResult | null
  // The city is on screen, or could not be: the countdown may start.
  onCityShown: () => void
}

/**
 * The figure beside the steps: the sea, the example city rising with the steps, then the city
 * just built. The captures cross-fade (at once with reduced motion); the figure is decorative,
 * its caption speaks.
 */
export function ProgressFigure({ stage, caption, veiled, city, onCityShown }: ProgressFigureProps) {
  const capture = captureOf(stage)
  // The captures so far stay under the next for the fade, and the next one loads ahead.
  const upTo = capture === null ? 0 : CAPTURES.indexOf(capture) + 1
  return (
    <figure className={styles.figure}>
      <div aria-hidden="true">
        <ChartSea className={styles.sea}>
          {CAPTURES.slice(0, upTo + 1).map((name) => (
            <img
              key={name}
              className={styles.capture}
              data-shown={name === capture || undefined}
              src={`/progress/${name}-1280.webp`}
              srcSet={`/progress/${name}-640.webp 640w, /progress/${name}-1280.webp 1280w`}
              sizes="(min-width: 1024px) 50vw, 100vw"
              width={1280}
              height={1080}
              alt=""
            />
          ))}
          {stage === 'city' && city && (
            <div className={styles.city}>
              <CityBoundary onFailed={onCityShown}>
                <Suspense fallback={null}>
                  <ProgressCity result={city} onDrawn={onCityShown} />
                </Suspense>
              </CityBoundary>
            </div>
          )}
          <div className={styles.veil} data-shown={veiled || undefined} />
        </ChartSea>
      </div>
      <figcaption className={styles.caption}>
        <Glass radius="md" className={styles.legend}>
          <span className={styles.dot} data-tone={caption.tone} />
          {caption.text}
        </Glass>
      </figcaption>
    </figure>
  )
}

/** Without WebGL, or if three.js does not load: the full example city stays. */
class CityBoundary extends Component<{ onFailed: () => void; children: ReactNode }> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override componentDidCatch() {
    this.props.onFailed()
  }

  override render() {
    return this.state.failed ? null : this.props.children
  }
}
