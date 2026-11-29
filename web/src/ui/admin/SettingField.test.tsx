import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SettingField } from './SettingField'

const field = (props: { changed?: boolean; error?: string; decimal?: boolean }) =>
  renderToStaticMarkup(
    <SettingField
      id="site-limit"
      label="Daily limit for the whole site"
      unit="analyses"
      help="Default 200 analyses · at least the per-user quota"
      value="8"
      onChange={() => {}}
      onLeave={() => {}}
      changed={props.changed ?? false}
      error={props.error}
      decimal={props.decimal}
    />,
  )

describe('SettingField', () => {
  it('is a numeric field labelled, and described by its unit and its help', () => {
    const html = field({})
    expect(html).toContain('<label for="site-limit"')
    expect(html).toContain('inputMode="numeric"')
    expect(html).toContain('aria-describedby="site-limit-unit site-limit-help"')
    expect(html).not.toContain('aria-invalid')
    expect(html).not.toContain('· changed')
  })

  it('says when it is changed', () => {
    expect(field({ changed: true })).toContain('at least the per-user quota · changed</p>')
  })

  it('ties its error to the field, as an alert', () => {
    const html = field({
      changed: true,
      error: 'The daily site limit must be at least the per-user quota.',
    })
    expect(html).toContain('aria-invalid="true"')
    expect(html).toContain('aria-describedby="site-limit-error site-limit-unit site-limit-help"')
    expect(html).toMatch(/<p id="site-limit-error" role="alert"[^>]*>.*The daily site limit must/)
  })

  it('accepts a fraction when asked', () => {
    expect(field({ decimal: true })).toContain('inputMode="decimal"')
  })

  it('can be held read-only while saving', () => {
    const html = renderToStaticMarkup(
      <SettingField
        id="workers"
        label="Parallel analyses"
        unit="workers"
        help="Default 2 workers · 1 to 8"
        value="2"
        onChange={() => {}}
        onLeave={() => {}}
        changed={false}
        readOnly
      />,
    )
    expect(html).toContain('readOnly=""')
  })

  it('takes a time of day, without a unit', () => {
    const html = renderToStaticMarkup(
      <SettingField
        id="return"
        label="Back around"
        help="Optional · shown on each visitor's clock"
        value="15:00"
        onChange={() => {}}
        onLeave={() => {}}
        changed={false}
        time
      />,
    )
    expect(html).toContain('type="time"')
    expect(html).not.toContain('inputMode')
    expect(html).toContain('aria-describedby="return-help"')
  })
})
