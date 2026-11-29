import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Badge } from './Badge'
import styles from './Badge.module.css'

describe('Badge', () => {
  it('names a role and marks a likely one', () => {
    expect(renderToStaticMarkup(<Badge kind="role" fileRole="entry-point" />)).toContain(
      'Entry point',
    )
    const likely = renderToStaticMarkup(<Badge kind="role" fileRole="conductor" likely />)
    expect(likely).toContain('Conductor · likely')
  })

  it('always writes the language name next to its dot', () => {
    const html = renderToStaticMarkup(<Badge kind="language" language="other" />)
    expect(html).toContain('Not analyzed')
    expect(html).toContain('data-language="other"')
  })

  it('writes a tag as it is given, on the neutral look', () => {
    const html = renderToStaticMarkup(<Badge kind="tag" label="9 files" />)
    expect(html).toMatch(/^<span class="[^"]+">9 files<\/span>$/)
  })

  it('lets a long tag wrap only when asked', () => {
    const one = renderToStaticMarkup(<Badge kind="tag" label="A sentence" />)
    const wraps = renderToStaticMarkup(<Badge kind="tag" label="A sentence" wraps />)
    expect(wraps.match(/class="([^"]+)"/)?.[1]?.split(' ')).toHaveLength(2)
    expect(one.match(/class="([^"]+)"/)?.[1]?.split(' ')).toHaveLength(1)
  })

  it('pairs every status with a word and a hidden icon', () => {
    for (const [status, word] of [
      ['queued', 'Queued'],
      ['building', 'Building'],
      ['done', 'Done'],
      ['failed', 'Failed'],
      ['cancelled', 'Cancelled'],
    ] as const) {
      const html = renderToStaticMarkup(<Badge kind="status" status={status} />)
      expect(html).toContain(word)
      expect(html).toContain('aria-hidden="true"')
    }
  })
})

describe('Badge, language name', () => {
  it('writes a given name in place of the language label', () => {
    const html = renderToStaticMarkup(<Badge kind="language" language="other" name="PowerShell" />)
    expect(html).toContain('PowerShell')
    expect(html).not.toContain('Not analyzed')
  })
})

describe('Badge, user status', () => {
  it('writes the account state next to a hidden icon, in its own tone', () => {
    for (const [status, word] of [
      ['active', 'Active'],
      ['blocked', 'Blocked'],
    ] as const) {
      const html = renderToStaticMarkup(<Badge kind="user" status={status} />)
      expect(html).toContain(word)
      expect(html).toContain('aria-hidden="true"')
      expect(html.match(/class="([^"]+)"/)?.[1]?.split(' ')).toEqual([styles.badge, styles[status]])
    }
  })
})
