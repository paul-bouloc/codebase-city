import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AlertBanner, AlertBanners } from './AlertBanner'

describe('AlertBanner', () => {
  it('is a status, even for an error, with the fact first', () => {
    const html = renderToStaticMarkup(
      <AlertBanner tone="error" fact="Failure rate above 10%.">
        6 of the last 50 analyses failed.
      </AlertBanner>,
    )
    expect(html).toContain('role="status"')
    expect(html).not.toContain('role="alert"')
    expect(html).toMatch(/<strong[^>]*>Failure rate above 10%.<\/strong> 6 of the last 50/)
  })

  it('draws no stack when no banner is there', () => {
    const calm = false
    expect(renderToStaticMarkup(<AlertBanners>{calm && <p>x</p>}</AlertBanners>)).toBe('')
    expect(
      renderToStaticMarkup(
        <AlertBanners>
          {calm && <p>x</p>}
          {calm && <p>y</p>}
        </AlertBanners>,
      ),
    ).toBe('')
    expect(
      renderToStaticMarkup(
        <AlertBanners>
          {calm && <p>x</p>}
          <AlertBanner tone="warning" fact="Daily limit reached." />
        </AlertBanners>,
      ),
    ).toContain('Daily limit reached.')
  })
})
