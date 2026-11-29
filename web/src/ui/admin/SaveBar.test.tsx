import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SaveBar } from './SaveBar'

describe('SaveBar', () => {
  const bar = (props: { dirty: boolean; invalid?: boolean; saved?: boolean; message: string }) =>
    renderToStaticMarkup(<SaveBar {...props} onDiscard={() => {}} onSave={() => {}} />)

  const saveButton = (html: string) =>
    html.match(/<button[^>]*>(?:(?!<\/button>).)*Save<\/span>/)?.[0] ?? ''

  it('blocks Save while a field needs a fix, tied to the reason', () => {
    const html = bar({ dirty: true, invalid: true, message: '1 field needs a fix before saving.' })
    const save = saveButton(html)
    expect(save).toContain('aria-disabled="true"')
    const messageId = html.match(/<p id="([^"]+)"[^>]*>1 field needs a fix/)?.[1]
    expect(messageId).toBeTruthy()
    expect(save).toContain(`aria-describedby="${messageId}"`)
  })

  it('lets Save act when there are valid changes', () => {
    const save = saveButton(
      bar({ dirty: true, message: '1 unsaved change · daily site limit 200 → 250' }),
    )
    expect(save).not.toContain('aria-disabled')
    expect(save).not.toContain('aria-describedby')
  })

  it('blocks both buttons with nothing to save', () => {
    const html = bar({ dirty: false, message: 'No unsaved changes' })
    expect(html.match(/aria-disabled="true"/g)).toHaveLength(2)
  })

  it('reads out a refused or a done save, not the count of changes', () => {
    const status = (html: string) => html.match(/<span role="status"[^>]*>([^<]*)<\/span>/)?.[1]
    expect(
      status(bar({ dirty: true, message: '1 unsaved change · daily site limit 200 → 25' })),
    ).toBe('')
    expect(
      status(bar({ dirty: true, invalid: true, message: '1 field needs a fix before saving.' })),
    ).toBe('1 field needs a fix before saving.')
    expect(status(bar({ dirty: false, saved: true, message: 'All changes saved' }))).toBe(
      'All changes saved',
    )
  })
})
