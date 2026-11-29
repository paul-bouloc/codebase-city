import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { StepTimeline } from './StepTimeline'

describe('StepTimeline', () => {
  it('lists the time in line, then each step placed on the axis', () => {
    const html = renderToStaticMarkup(
      <StepTimeline
        label="Steps"
        queue={{ label: 'Queued', seconds: 72, detail: 'waited in line' }}
        steps={[
          {
            key: 'downloading',
            label: 'Downloading',
            state: 'done',
            start: 0,
            duration: 20,
            detail: '38 MB archive',
          },
          { key: 'reading', label: 'Reading files', state: 'done', start: 20, duration: 80 },
        ]}
        total={100}
        note="Bars on one time axis."
      />,
    )
    expect(html).toContain('<ol aria-label="Steps"')
    expect(html).toMatch(
      /Queued<span class="visually-hidden">, time in line<\/span>.*1:12.*waited in line/,
    )
    expect(html).toContain('style="left:0%;width:20%"')
    expect(html).toContain('style="left:20%;width:80%"')
    expect(html).toMatch(
      /Downloading<span class="visually-hidden">, done<\/span>.*20 s.*38 MB archive/,
    )
    expect(html).toContain('Bars on one time axis.')
  })

  it('says which step failed, and leaves the next ones without a bar', () => {
    const html = renderToStaticMarkup(
      <StepTimeline
        label="Steps"
        steps={[
          {
            key: 'parsing',
            label: 'Parsing',
            state: 'failed',
            start: 0,
            duration: 40,
            detail: 'Too large · Error ref E-7F2A',
          },
          { key: 'resolving', label: 'Resolving imports', state: 'upcoming' },
        ]}
        total={40}
      />,
    )
    expect(html).toContain('Parsing<span class="visually-hidden">, failed</span>')
    expect(html).toContain('Error ref E-7F2A')
    expect(html).toMatch(/Resolving imports<span class="visually-hidden">, not started<\/span>.*—/)
    expect(html.match(/style="left/g)).toHaveLength(1)
  })
})
