import { forwardRef, type KeyboardEvent, type ReactNode } from 'react'
import { Icon } from '../../../ui/brand/Icon'
import { Glass } from '../../parts/Glass'
import { useContentHeight } from '../use-content-height'
import styles from './QuestionPanel.module.css'

const TEXT = {
  label: 'Guide',
  back: 'Back to questions',
  collapse: 'Collapse the guide',
}

interface QuestionPanelProps {
  title: ReactNode
  subtitle: string
  onBack: () => void
  /** What the way back says; "Back to questions" if absent. */
  backLabel?: string
  /** Folds the guide; a panel without it has no such button. */
  onCollapse?: () => void
  /** Shown again as it was (back from the list of dependents): it does not come in. */
  still?: boolean
  /** Keys pressed anywhere in the panel. */
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void
  children: ReactNode
}

/** The answer to one of the guide's questions: the way back, the question, then the answer. */
export const QuestionPanel = forwardRef<HTMLHeadingElement, QuestionPanelProps>(
  function QuestionPanel(
    {
      title,
      subtitle,
      onBack,
      backLabel = TEXT.back,
      onCollapse,
      still = false,
      onKeyDown,
      children,
    },
    titleRef,
  ) {
    // The panel eases from one height to the next: a file chosen, a list opened.
    const { boxRef, contentRef, height } = useContentHeight<HTMLDivElement, HTMLDivElement>()
    return (
      <Glass
        ref={boxRef}
        as="section"
        className={still ? `${styles.panel} ${styles.still}` : styles.panel}
        style={{ height }}
        aria-label={TEXT.label}
        onKeyDown={onKeyDown}
      >
        <div ref={contentRef} className={styles.content}>
          <div className={styles.head}>
            <button
              type="button"
              className={styles.icon}
              aria-label={backLabel}
              title={backLabel}
              onClick={onBack}
            >
              <Icon name="arrow-left" size={18} />
            </button>
            <div className={styles.words}>
              <h2 ref={titleRef} tabIndex={-1} className={styles.title}>
                {title}
              </h2>
              <span className={styles.subtitle}>{subtitle}</span>
            </div>
            {onCollapse && (
              <button
                type="button"
                className={styles.icon}
                aria-label={TEXT.collapse}
                aria-expanded={true}
                onClick={onCollapse}
              >
                <Icon name="chevron-down" size={18} />
              </button>
            )}
          </div>
          {children}
        </div>
      </Glass>
    )
  },
)
