import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CancelAnalysisDialog, type CancelPhase } from './CancelAnalysisDialog'

const NOW = new Date('2026-11-29T16:00:00Z')
const BUILDING = {
  repo: 'getsentry/sentry',
  launcher: 'ines-duarte',
  state: 'building',
  stage: 'analyzing',
  startedAt: new Date('2026-11-29T15:58:00Z'),
  charged: true,
} as const

function render(phase: CancelPhase, analysis = BUILDING) {
  return renderToStaticMarkup(
    <CancelAnalysisDialog
      analysis={analysis}
      phase={phase}
      now={NOW}
      onCancel={() => {}}
      onClose={() => {}}
    />,
  )
}

describe('CancelAnalysisDialog', () => {
  it('says where the build stands, red only on the button that cancels', () => {
    const html = render('asking')
    expect(html).toContain('Cancel this analysis?')
    expect(html).toContain('is at Analyzing, 2 min in.')
    expect(html).toContain('Keep running')
    expect(html).toMatch(/>Cancel and refund</)
    expect(html).not.toContain('role="alert"')
  })

  it('keeps a waiting analysis in line by default', () => {
    const html = render('asking', {
      ...BUILDING,
      state: 'queued',
      stage: null,
      startedAt: null,
    } as never)
    expect(html).toContain('Keep in line')
    expect(html).toContain('is waiting in line.')
  })

  it('waits for the answer, then says a failure changed nothing', () => {
    expect(render('cancelling')).toContain('Cancelling…')
    const failed = render('failed')
    expect(failed).toContain('The analysis couldn’t be cancelled.')
    expect(failed).toContain('Nothing was changed.')
    expect(failed).toContain('Try again')
  })
})
