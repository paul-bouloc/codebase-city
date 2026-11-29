import type { ReactNode } from 'react'
import type { StepState } from '../feedback/analysis-steps'
import styles from './StepTimeline.module.css'
import { barPlace, formatDuration } from './step-timeline'

export const TIMELINE_TEXT = {
  states: {
    done: 'done',
    current: 'in progress',
    upcoming: 'not started',
    failed: 'failed',
    cancelled: 'cancelled',
  } satisfies Record<StepState, string>,
  queued: 'time in line',
  notStarted: '—',
}

export interface TimelineQueue {
  label: string
  // Time in line, outside the axis and the duration.
  seconds: number
  detail?: ReactNode
}

export interface TimelineStep {
  key: string
  label: string
  state: StepState
  // Seconds from the end of the queue. An upcoming step has neither.
  start?: number
  duration?: number
  // "38 MB archive"; for a failure, the cause and the error reference.
  detail?: ReactNode
}

interface StepTimelineProps {
  // Names the list: "Steps".
  label: string
  queue?: TimelineQueue
  steps: readonly TimelineStep[]
  // The end of the axis, in seconds from the end of the queue: the run so far, or all of it.
  total: number
  // Under the timeline: how to read it.
  note?: ReactNode
}

// The steps of one analysis on one time axis, each bar placed at its start and its duration.
export function StepTimeline({ label, queue, steps, total, note }: StepTimelineProps) {
  return (
    <div className={styles.wrap}>
      <ol aria-label={label} className={styles.list}>
        {queue && (
          <li className={styles.row}>
            <span className={styles.label}>
              {queue.label}
              <span className="visually-hidden">, {TIMELINE_TEXT.queued}</span>
            </span>
            <span className={styles.rail} aria-hidden="true">
              <span className={styles.queue} />
            </span>
            <span className={styles.duration}>{formatDuration(queue.seconds)}</span>
            <span className={styles.detail}>{queue.detail}</span>
          </li>
        )}
        {steps.map((step) => {
          const placed = step.start !== undefined && step.duration !== undefined
          const place = placed ? barPlace(step.start ?? 0, step.duration ?? 0, total) : null
          return (
            <li key={step.key} className={`${styles.row} ${styles[step.state]}`}>
              <span className={styles.label}>
                {step.label}
                <span className="visually-hidden">, {TIMELINE_TEXT.states[step.state]}</span>
              </span>
              <span className={styles.rail} aria-hidden="true">
                {place && (
                  <span
                    className={styles.bar}
                    style={{ left: `${place.left * 100}%`, width: `${place.width * 100}%` }}
                  />
                )}
              </span>
              <span className={styles.duration}>
                {placed ? formatDuration(step.duration ?? 0) : TIMELINE_TEXT.notStarted}
              </span>
              <span className={styles.detail}>{step.detail}</span>
            </li>
          )
        })}
      </ol>
      {note && <p className={styles.note}>{note}</p>}
    </div>
  )
}
