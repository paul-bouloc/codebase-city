import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Switch } from './Switch'

describe('Switch', () => {
  it('is a button with the switch role, named and described by the texts beside it', () => {
    const html = renderToStaticMarkup(
      <Switch checked={false} onChange={() => {}} labelledBy="name" describedBy="help" />,
    )
    expect(html).toContain('type="button"')
    expect(html).toContain('role="switch"')
    expect(html).toContain('aria-checked="false"')
    expect(html).toContain('aria-labelledby="name"')
    expect(html).toContain('aria-describedby="help"')
  })

  it('says when it is on', () => {
    const html = renderToStaticMarkup(<Switch checked onChange={() => {}} labelledBy="name" />)
    expect(html).toContain('aria-checked="true"')
    expect(html).not.toContain('aria-describedby')
  })

  it('can carry its own name, at the admin size', () => {
    const html = renderToStaticMarkup(
      <Switch checked={false} onChange={() => {}} label="Hidden from the gallery" size="sm" />,
    )
    expect(html).toContain('aria-label="Hidden from the gallery"')
    expect(html).not.toContain('aria-labelledby')
    expect(html).toMatch(/class="[^"]*switch[^"]* [^"]*sm/)
  })
})
