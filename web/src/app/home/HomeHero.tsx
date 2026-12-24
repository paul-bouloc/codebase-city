import type { Ref } from 'react'
import type { Language } from '../../data/file-kinds'
import { LanguageDot } from '../../screen/parts/LanguageDot'
import { useSession } from '../session/use-session'
import { HeroCity } from './HeroCity'
import styles from './HomeHero.module.css'
import { HomeUrlField } from './HomeUrlField'

const TEXT = {
  title: 'Explore any GitHub repository as a city.',
  subtitle:
    'Folders become islands, files become buildings, imports become bridges. A guide shows you around.',
  try: 'Try',
  out: 'Free · Public repositories · Sign in with GitHub to build a new city',
  in: 'Free · Public repositories',
}

// Built cities, one per language family; each opens its own page.
const EXAMPLES: readonly { repo: string; language: Language }[] = [
  { repo: 'expressjs/express', language: 'javascript' },
  { repo: 'fastapi/fastapi', language: 'python' },
  { repo: 'microsoft/vscode', language: 'typescript' },
]

interface HomeHeroProps {
  headingRef?: Ref<HTMLHeadingElement>
  // Around the field that builds a city.
  fieldRef?: Ref<HTMLDivElement>
}

export function HomeHero({ headingRef, fieldRef }: HomeHeroProps) {
  const session = useSession()
  return (
    <section className={styles.hero}>
      <div className={styles.text}>
        <h1 ref={headingRef} tabIndex={-1} className={styles.title}>
          {TEXT.title}
        </h1>
        <p className={styles.subtitle}>{TEXT.subtitle}</p>
        <div ref={fieldRef} className={styles.field}>
          <HomeUrlField />
        </div>
        <div className={styles.examples}>
          <span className={styles.try}>{TEXT.try}</span>
          <ul className={styles.chips}>
            {EXAMPLES.map(({ repo, language }) => (
              <li key={repo}>
                <a className={styles.chip} href={`/${repo}`}>
                  <LanguageDot language={language} size={8} />
                  {repo}
                </a>
              </li>
            ))}
          </ul>
        </div>
        <p className={styles.note}>{session ? TEXT.in : TEXT.out}</p>
      </div>
      <HeroCity />
    </section>
  )
}
