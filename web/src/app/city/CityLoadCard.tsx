import type { Ref } from 'react'
import { Glass } from '../../screen/parts/Glass'
import { Button } from '../../ui/actions/Button'
import { Spinner } from '../../ui/feedback/Spinner'
import styles from './CityLoadCard.module.css'

const TEXT = {
  loading: 'Loading the city…',
  failed: 'The city didn’t load.',
  failedBody: 'Check your connection and try again.',
  retry: 'Try again',
}

interface CityLoadCardProps {
  // "pallets/flask", shown in capitals above the title.
  repo: string
  failed: boolean
  onRetry: () => void
  // Another failure than the city's own (the page itself broke).
  failedTitle?: string
  cardRef?: Ref<HTMLDivElement>
}

// Over the sea while the city comes, in one step: no bar, the browser undoes the brotli and the
// size it announces is the compressed one. The loading line is a status that stays in place; a
// failure is a new alert, so both are announced.
export function CityLoadCard({
  repo,
  failed,
  onRetry,
  failedTitle = TEXT.failed,
  cardRef,
}: CityLoadCardProps) {
  return (
    <div className={styles.sea}>
      <Glass ref={cardRef} tabIndex={-1} className={styles.card}>
        <p className={styles.eyebrow}>{repo}</p>
        <div role="status">
          {!failed && (
            <p className={styles.title}>
              <Spinner className={styles.spinner} />
              {TEXT.loading}
            </p>
          )}
        </div>
        {failed && (
          <div role="alert" className={styles.failure}>
            <p className={styles.title}>{failedTitle}</p>
            <p className={styles.line}>{TEXT.failedBody}</p>
          </div>
        )}
        {failed && (
          <div>
            <Button variant="primary" icon="refresh" onClick={onRetry}>
              {TEXT.retry}
            </Button>
          </div>
        )}
      </Glass>
    </div>
  )
}
