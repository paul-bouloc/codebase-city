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
  cardRef?: Ref<HTMLDivElement>
}

// Over the sea while the city comes, in one step: no bar, the browser undoes the brotli and the
// size it announces is the compressed one.
export function CityLoadCard({ repo, failed, onRetry, cardRef }: CityLoadCardProps) {
  return (
    <div className={styles.sea}>
      <Glass
        ref={cardRef}
        tabIndex={-1}
        className={styles.card}
        role={failed ? 'alert' : 'status'}
        aria-live={failed ? undefined : 'polite'}
        aria-busy={!failed}
      >
        <p className={styles.eyebrow}>{repo}</p>
        <p className={styles.title}>
          {!failed && <Spinner className={styles.spinner} />}
          {failed ? TEXT.failed : TEXT.loading}
        </p>
        {failed && (
          <>
            <p className={styles.line}>{TEXT.failedBody}</p>
            <div>
              <Button variant="primary" icon="refresh" onClick={onRetry}>
                {TEXT.retry}
              </Button>
            </div>
          </>
        )}
      </Glass>
    </div>
  )
}
