import type { ReactNode } from 'react'
import { Badge } from '../../ui/display/Badge'
import styles from './HowItWorks.module.css'
import { StepPaste, StepRead, StepTour } from './how-it-works-art'

const TEXT = {
  title: 'How it works',
  step: (n: number) => `Step ${n}`,
  noAi: 'No AI: everything is computed from the code',
}

const STEPS: readonly { title: string; body: string; art: ReactNode; extra?: ReactNode }[] = [
  {
    title: 'Paste a repository',
    body: 'Any public GitHub repository, as a URL or as owner/repo. Cities already built open instantly.',
    art: <StepPaste />,
  },
  {
    title: 'We read the code',
    body: 'Every file is parsed, every import resolved, and the folders are laid out as a map.',
    art: <StepRead />,
    extra: <Badge kind="tag" label={TEXT.noAi} wraps />,
  },
  {
    title: 'Take the tour',
    body: 'Fly over the islands, open any building, or let the guide walk you through the architecture, from the entry point down.',
    art: <StepTour />,
  },
]

export function HowItWorks() {
  return (
    <section className={styles.section} aria-labelledby="how-it-works">
      <h2 id="how-it-works" className={styles.title}>
        {TEXT.title}
      </h2>
      <ol className={styles.steps}>
        {STEPS.map(({ title, body, art, extra }, index) => (
          <li key={title} className={styles.card}>
            <div className={styles.art} aria-hidden="true">
              {art}
            </div>
            <div className={styles.body}>
              <p className={styles.eyebrow}>{TEXT.step(index + 1)}</p>
              <h3 className={styles.stepTitle}>{title}</h3>
              <p className={styles.text}>{body}</p>
              {extra}
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}
