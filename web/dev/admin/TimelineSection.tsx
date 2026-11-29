import { useEffect, useState } from 'react'
import { SegmentedControl } from '../../src/ui/actions/SegmentedControl'
import { StepTimeline, type TimelineStep } from '../../src/ui/admin/StepTimeline'
import styles from './AdminPage.module.css'
import { DONE_STEPS } from './measure-samples'

type Run = 'done' | 'failed' | 'running'

const QUEUE = { label: 'Queued', seconds: 72, detail: 'waited in line' }

// Parsing fails 40 s in: what follows has no bar.
function failedSteps(): TimelineStep[] {
  return DONE_STEPS.map((step, index) => {
    if (index < 2) {
      return step
    }
    if (index === 2) {
      return {
        ...step,
        state: 'failed',
        duration: 40,
        detail: 'Too large: over 50,000 source files · Error ref E-7F2A',
      }
    }
    return { key: step.key, label: step.label, state: 'upcoming' }
  })
}

// Live: the step in progress grows with the clock.
function runningSteps(elapsed: number): TimelineStep[] {
  return DONE_STEPS.map((step) => {
    const start = step.start ?? 0
    const end = start + (step.duration ?? 0)
    if (elapsed >= end) {
      return step
    }
    if (elapsed >= start) {
      return { ...step, state: 'current', duration: elapsed - start, detail: undefined }
    }
    return { key: step.key, label: step.label, state: 'upcoming' }
  })
}

export function TimelineSection() {
  const [run, setRun] = useState<Run>('done')
  const [elapsed, setElapsed] = useState(0)

  useEffect(() => {
    if (run !== 'running') {
      return
    }
    setElapsed(0)
    // Ten seconds of the run each second, round and round.
    const timer = window.setInterval(() => setElapsed((before) => (before + 10) % 151), 1000)
    return () => window.clearInterval(timer)
  }, [run])

  const steps =
    run === 'done' ? DONE_STEPS : run === 'failed' ? failedSteps() : runningSteps(elapsed)
  const total = run === 'done' ? 151 : run === 'failed' ? 70 : Math.max(elapsed, 1)

  return (
    <section className={styles.section} aria-labelledby="timeline-title">
      <h2 id="timeline-title" className="eyebrow-mono">
        Steps timeline
      </h2>
      <div className={styles.devTools}>
        <SegmentedControl
          label="Run (development)"
          options={[
            { value: 'done', label: 'Done' },
            { value: 'failed', label: 'Failed' },
            { value: 'running', label: 'Running' },
          ]}
          value={run}
          onChange={setRun}
          size="sm"
        />
      </div>
      <div className={styles.card}>
        <StepTimeline
          label="Steps"
          queue={QUEUE}
          steps={steps}
          total={total}
          note={
            run === 'done'
              ? 'Bars on one time axis from the end of the queue (0:00) to the end (2:31). Hatched: time in line, not counted in duration.'
              : undefined
          }
        />
      </div>
    </section>
  )
}
