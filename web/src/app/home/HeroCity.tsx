import { useQuery } from '@tanstack/react-query'
import { Component, lazy, type ReactNode, Suspense, useEffect, useState } from 'react'
import { Glass } from '../../screen/parts/Glass'
import { cityQuery } from '../city/city-request'
import { fullName } from '../routes/repo-name'
import { ChartSea } from '../site/ChartSea'
import styles from './HeroCity.module.css'
import { HERO_REPO, heroCaption, wantsHeroCity, whenIdle } from './hero-city'

const HeroCityView = lazy(async () => ({ default: (await import('./HeroCityView')).HeroCityView }))

const TEXT = {
  open: 'Open this city',
}

/**
 * The hero's figure: the chart's sea first, then a real city once the page is idle. Without
 * WebGL, saving data, without that city on the server, or when anything fails, it stays the sea.
 */
export function HeroCity() {
  const [wanted, setWanted] = useState(false)
  useEffect(() => whenIdle(() => setWanted(wantsHeroCity())), [])
  const city = useQuery({ ...cityQuery(HERO_REPO), enabled: wanted, retry: false })
  const [broken, setBroken] = useState(false)
  const result = city.data?.kind === 'city' && !broken ? city.data.result : null
  const repo = fullName(HERO_REPO)

  return (
    <figure className={styles.figure}>
      <ChartSea className={styles.sea}>
        {result && (
          <Fallback onError={() => setBroken(true)}>
            <Suspense fallback={null}>
              <HeroCityView result={result} />
            </Suspense>
          </Fallback>
        )}
      </ChartSea>
      {result && (
        <figcaption className={styles.caption}>
          <Glass radius="md" className={styles.legend}>
            <span className={styles.repo}>{repo}</span>
            <span className={styles.counts}>{heroCaption(result)}</span>
          </Glass>
          <Glass radius="md">
            <a className={styles.open} href={`/${repo}`}>
              {TEXT.open} <span aria-hidden="true">→</span>
            </a>
          </Glass>
        </figcaption>
      )}
    </figure>
  )
}

interface FallbackProps {
  children: ReactNode
  onError: () => void
}

// The engine failing (no context after all, a chunk gone after a deploy) leaves the sea.
class Fallback extends Component<FallbackProps, { failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override componentDidCatch() {
    this.props.onError()
  }

  override render() {
    return this.state.failed ? null : this.props.children
  }
}
