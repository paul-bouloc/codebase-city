import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LineChart } from './LineChart'

const POINTS = [120, 143, 200].map((value, index) => ({ label: `Oct ${24 + index}`, value }))

const render = (props: { annotation?: string; withReference?: boolean; open?: boolean } = {}) =>
  renderToStaticMarkup(
    <LineChart
      title="Analyses per day"
      current="today 200"
      points={POINTS}
      ticks={[
        { index: 0, label: 'Oct 24' },
        { index: 2, label: 'Today' },
      ]}
      reference={props.withReference ? { value: 200, label: 'site limit 200' } : undefined}
      annotation={props.annotation}
      summary="Analyses per day, last 3 days. Today 200."
      table={{ id: 'days', open: props.open ?? false, onToggle: () => {} }}
    />,
  )

describe('LineChart', () => {
  it('is a picture with a summary, named by its title, with a table to read instead', () => {
    const html = render()
    expect(html).toContain('<figcaption')
    expect(html).toContain('Analyses per day')
    expect(html).toContain('today 200')
    expect(html).toContain('role="img" aria-label="Analyses per day, last 3 days. Today 200."')
    expect(html).toMatch(/aria-expanded="false"[^>]*>View as a table</)
    expect(html).not.toContain('aria-controls')
    const open = render({ open: true })
    expect(open).toMatch(/aria-expanded="true" aria-controls="days"[^>]*>Hide the table</)
  })

  it('draws three ticks up to a round top, and labels the days asked for', () => {
    const html = render()
    expect(html.match(/>0<\/text>|>100<\/text>|>200<\/text>/g)).toEqual([
      '>0</text>',
      '>100</text>',
      '>200</text>',
    ])
    expect(html).toContain('text-anchor="start"')
    expect(html).toMatch(/text-anchor="end"[^>]*>Today<\/text>/)
  })

  it('draws the reference line with its label, and the annotation under the plot', () => {
    const html = render({ withReference: true, annotation: 'Oct 25: a slow day.' })
    expect(html).toContain('site limit 200</text>')
    // 200 is the top of the axis: the label goes under the line, inside the plot.
    expect(html).toMatch(/dominant-baseline="hanging"[^>]*>site limit 200/)
    expect(html).toContain('Oct 25: a slow day.')
  })

  it('shows no tooltip until the mouse is over it', () => {
    expect(render()).not.toContain('role="tooltip"')
  })

  it('draws the point of a single day', () => {
    const html = renderToStaticMarkup(
      <LineChart
        title="Analyses per day"
        points={[{ label: 'Oct 29', value: 143 }]}
        ticks={[]}
        summary="Analyses per day. Today 143."
        table={{ id: 'days', open: false, onToggle: () => {} }}
      />,
    )
    expect(html.match(/<circle/g)).toHaveLength(1)
    expect(render().match(/<circle/g)).toBeNull()
  })
})
