import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { StatTile } from './StatTile'

describe('StatTile', () => {
  it('measures against its ceiling with a named meter', () => {
    const html = renderToStaticMarkup(
      <StatTile
        label="Analyses today"
        value="143"
        unit="/ 200"
        context="57 left · resets at 1:00 AM"
        meter={{ value: 143, max: 200, label: 'Analyses today, of the daily site limit' }}
      />,
    )
    expect(html).toContain(
      '<meter class="visually-hidden" aria-label="Analyses today, of the daily site limit" min="0" max="200" value="143">',
    )
    expect(html).toContain('width:71.5%')
    expect(html).toContain('57 left · resets at 1:00 AM')
  })

  it('keeps an overflowing value inside its meter', () => {
    const html = renderToStaticMarkup(
      <StatTile label="Analyses" value="230" meter={{ value: 230, max: 200, label: 'Analyses' }} />,
    )
    expect(html).toContain('value="230"')
    expect(html).toContain('width:100%')
  })

  it('has no meter without a ceiling, and lists pairs when given', () => {
    const html = renderToStaticMarkup(
      <StatTile
        label="Failed today"
        value="6"
        breakdown={[
          { label: 'too large', count: 3 },
          { label: 'timeout', count: 1 },
        ]}
      />,
    )
    expect(html).not.toContain('<meter')
    expect(html).toMatch(
      /<dt title="too large">too large<\/dt><dd>3<\/dd>.*<dt title="timeout">timeout<\/dt><dd>1<\/dd>/,
    )
  })
})
