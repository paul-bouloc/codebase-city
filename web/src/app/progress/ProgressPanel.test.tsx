import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ProgressPanel, type ProgressPanelProps } from './ProgressPanel'
import type { Photo } from './photo'
import { progressView } from './progress-view'

function photo(fields: Partial<Photo> = {}): Photo {
  return {
    repo: 'pallets/flask',
    state: 'queued',
    stage: null,
    failure: null,
    limit: null,
    cancelledBy: null,
    position: 2,
    queuedAt: new Date('2026-11-28T10:00:00Z'),
    startedAt: null,
    finishedAt: null,
    refunded: false,
    cost: 1,
    live: null,
    ...fields,
  }
}

function render(read: Photo, props: Partial<ProgressPanelProps> = {}): string {
  return renderToStaticMarkup(
    <ProgressPanel
      photo={read}
      view={progressView(read, read.live)}
      reconnecting={false}
      now={new Date('2026-11-28T10:00:00Z')}
      quota={{ left: 8, limit: 10, resetsAt: new Date('2026-11-29T00:00:00Z') }}
      cancelling={false}
      cancelFailure={null}
      launching={false}
      countdown={null}
      onCancel={() => {}}
      onBuild={() => {}}
      onOpen={() => {}}
      {...props}
    />,
  )
}

describe('ProgressPanel', () => {
  it('lets the launcher cancel while queued, and no one else', () => {
    expect(render(photo())).toContain('Cancel and get your analysis back')
    expect(render(photo({ refunded: null }))).not.toContain('Cancel and get your analysis back')
    expect(render(photo())).toContain('You can leave this page')
  })

  it('tells its launcher the real cost once it is more than the one reserved', () => {
    const large = photo({ state: 'building', stage: 'analyzing', cost: 5 })
    expect(render(large)).toContain('This repository is large: this city uses 5 analyses.')
    // One reserved, or a small repository: nothing to add.
    expect(render(photo({ state: 'building', stage: 'analyzing' }))).not.toContain('is large')
    // Anyone else does not see what it costs.
    expect(render({ ...large, refunded: null, cost: null })).not.toContain('is large')
  })

  it('says why a cancel did not go through, while queued', () => {
    expect(render(photo(), { cancelFailure: 'failed' })).toContain('We couldn’t cancel the build.')
    expect(render(photo(), { cancelFailure: 'expired' })).toContain('Your session expired.')
    const started = photo({ state: 'building', stage: 'downloading' })
    expect(render(started, { cancelFailure: 'failed' })).not.toContain('couldn’t cancel')
  })

  it('says the build goes on while reconnecting', () => {
    const html = render(photo({ state: 'building', stage: 'downloading' }), { reconnecting: true })
    expect(html).toContain('Reconnecting…')
    expect(html).toContain('data-outcome="reconnecting"')
  })

  it('tells a failure, its refund and what to do', () => {
    const html = render(
      photo({
        state: 'failed',
        stage: 'downloading',
        failure: 'github_unavailable',
        refunded: true,
      }),
    )
    expect(html).toContain('role="alert"')
    expect(html).toContain('GitHub didn’t answer while we were downloading the code.')
    expect(html).toContain('Your analysis was refunded.')
    expect(html).toContain('GitHub status')
    expect(html).not.toContain('You can leave this page')
    expect(html).toContain('Try again')
    const visitor = render(
      photo({ state: 'failed', stage: 'downloading', failure: 'download_timeout', refunded: null }),
    )
    expect(visitor).not.toContain('Try again')
    expect(visitor).toContain('Back to the home page')
  })

  it('gives the quota back after a cancel', () => {
    const html = render(photo({ state: 'cancelled', refunded: true }))
    expect(html).toContain('Your analysis was given back: 8 of 10 left today.')
    expect(html).toContain('Build again')
    expect(render(photo({ state: 'cancelled', refunded: null }))).toContain(
      'This build was cancelled.',
    )
  })

  it('tells its launcher an administrator cancelled it, and no one else', () => {
    const cancelled = { state: 'cancelled', cancelledBy: 'admin' } as const
    const html = render(photo({ ...cancelled, refunded: true }))
    expect(html).toContain('An administrator cancelled this build.')
    expect(html).toContain('Your analysis was refunded.')
    expect(html).not.toContain('Build again')
    const visitor = render(photo({ ...cancelled, refunded: null }))
    expect(visitor).toContain('This build was cancelled.')
    expect(visitor).not.toContain('administrator')
  })

  it('counts down to the city once done', () => {
    const html = render(photo({ state: 'done', stage: 'storing' }), { countdown: 3 })
    expect(html).toContain('Your city is ready')
    expect(html).toContain('Opening by itself in 3 s')
  })
})
