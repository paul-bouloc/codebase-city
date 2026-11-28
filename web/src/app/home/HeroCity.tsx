import { Glass } from '../../screen/parts/Glass'
import { ChartSea } from '../site/ChartSea'
import styles from './HeroCity.module.css'
import { HERO, heroCaption } from './hero-city'

const TEXT = {
  open: 'Open this city',
}

/** The hero's figure: a capture of a city on the chart's sea, and a link to that city. */
export function HeroCity() {
  return (
    <figure className={styles.figure}>
      <ChartSea className={styles.sea}>
        <img
          className={styles.image}
          src="/home/hero-1280.webp"
          srcSet="/home/hero-640.webp 640w, /home/hero-1280.webp 1280w"
          sizes="(min-width: 1200px) 640px, 100vw"
          width={1280}
          height={1080}
          alt={HERO.alt}
          fetchPriority="high"
        />
      </ChartSea>
      <figcaption className={styles.caption}>
        <Glass radius="md" className={styles.legend}>
          <span className={styles.repo}>{HERO.repo}</span>
          <span className={styles.counts}>{heroCaption(HERO.files, HERO.islands)}</span>
        </Glass>
        <Glass radius="md">
          <a className={styles.open} href={`/${HERO.repo}`}>
            {TEXT.open} <span aria-hidden="true">→</span>
          </a>
        </Glass>
      </figcaption>
    </figure>
  )
}
