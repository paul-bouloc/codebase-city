import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RowMenu } from './RowMenu'

describe('RowMenu', () => {
  it('starts closed: a "…" named for its row', () => {
    const html = renderToStaticMarkup(
      <RowMenu
        label="Actions for lena-okafor"
        items={[{ key: 'block', label: 'Block…', onSelect: () => {} }]}
      />,
    )
    expect(html).toContain('aria-label="Actions for lena-okafor"')
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('aria-expanded="false"')
    // Three dots drawn, centred, rather than a "…" on the text's baseline.
    expect(html.match(/<circle/g)).toHaveLength(3)
    expect(html).not.toContain('role="menu"')
  })
})
