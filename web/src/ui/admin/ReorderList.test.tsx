import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ReorderList } from './ReorderList'

const ITEMS = [
  { key: 'a', name: 'vercel/next.js' },
  { key: 'b', name: 'fastapi/fastapi' },
  { key: 'c', name: 'microsoft/vscode' },
]

const render = (status?: string) =>
  renderToStaticMarkup(
    <ReorderList label="Featured order" items={ITEMS} onMove={() => {}} status={status} />,
  )

describe('ReorderList', () => {
  it('is a named ordered list of focusable items, told how to move', () => {
    const html = render()
    expect(html).toContain('<ol aria-label="Featured order"')
    expect(html).toContain('title="fastapi/fastapi"')
    const hintId = html.match(/<span id="([^"]+)" hidden="">Use the up and down arrows/)?.[1]
    expect(hintId).toBeTruthy()
    expect(
      html.match(new RegExp(`<li tabindex="0" aria-describedby="${hintId}"`, 'g')),
    ).toHaveLength(3)
  })

  it('names each button after its repository', () => {
    const html = render()
    expect(html).toContain('aria-label="Move fastapi/fastapi earlier"')
    expect(html).toContain('aria-label="Move fastapi/fastapi later"')
  })

  it('keeps the buttons that cannot act focusable, saying why', () => {
    const html = render()
    expect(html).toContain(
      'aria-label="Move vercel/next.js earlier, already first" aria-disabled="true"',
    )
    expect(html).toContain(
      'aria-label="Move microsoft/vscode later, already last" aria-disabled="true"',
    )
    expect(html.match(/aria-disabled="true"/g)).toHaveLength(2)
    expect(html).not.toMatch(/<button[^>]* disabled=""/)
  })

  it('confirms a move in a status line that is always there', () => {
    expect(render()).toMatch(/<p role="status"[^>]*><\/p>/)
    expect(render('fastapi/fastapi moved to #2 · saved')).toMatch(
      /<p role="status"[^>]*>fastapi\/fastapi moved to #2 · saved<\/p>/,
    )
  })
})
