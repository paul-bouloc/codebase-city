import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DependentsPanel } from './DependentsPanel'
import type { Dependent, Dependents } from './dependents'
import { sortedRows } from './dependents'

const noop = () => {}

/** `count` dependents of `src/nls.ts`, every third one a test, every other one direct. */
function dependents(count: number): Dependents {
  const rows: Dependent[] = Array.from({ length: count }, (_, at) => ({
    file: at + 1,
    path: `src/vs/part${at % 7}/file${at}.ts`,
    steps: at % 2 === 0 ? 1 : 3,
    lines: 1000 - at,
    test: at % 3 === 0,
  }))
  return {
    file: 0,
    rows,
    lowerPaths: rows.map((row) => row.path.toLowerCase()),
    direct: rows.filter((row) => row.steps === 1).length,
    tests: rows.filter((row) => row.test).length,
    order: (sort) => sortedRows(rows, sort),
  }
}

const panel = (list: Dependents, pick: string | null = null) =>
  renderToStaticMarkup(
    <DependentsPanel
      name="nls.ts"
      dependents={list}
      pick={pick}
      onPick={noop}
      onOpen={noop}
      onBack={noop}
    />,
  )

describe('DependentsPanel', () => {
  it('titles the list and counts the dependents', () => {
    const html = panel(dependents(6))
    expect(html).toContain('Files that depend on <code')
    expect(html).toContain('3 directly · 3 through other files · 2 tests')
    expect(html).toContain('6 files')
    expect(html).toContain('· longest first')
    expect(html).toContain('aria-label="Back to the answer"')
    // The list has no button to fold the guide: its way back is the answer.
    expect(html).not.toContain('Collapse the guide')
  })

  it('draws only the rows in view, however long the list', () => {
    const html = panel(dependents(10_000))
    const rows = html.match(/role="option"/g) ?? []
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThanOrEqual(9 + 1 + 2 * 6)
    expect(html).toContain('aria-setsize="10000"')
    expect(html).toContain('1–9 of 10,000')
    expect(html).toContain('scroll for more')
  })

  it('says how each row reaches the file, and which are tests', () => {
    const html = panel(dependents(3), 'src/vs/part0/file0.ts')
    expect(html).toContain('>direct<')
    expect(html).toContain('>via 2<')
    expect(html).toContain('>test<')
    expect(html).toContain('aria-selected="true"')
    expect(html).toContain('aria-activedescendant=')
  })

  it('marks the order on show', () => {
    const html = panel(dependents(3))
    expect(html).toContain('aria-label="Sort by lines, longest first" aria-pressed="true"')
    expect(html).toContain('LINES ↓')
  })

  it('keeps the help in view, and the key to the filter', () => {
    const html = panel(dependents(3))
    expect(html).toContain(
      '↑ ↓ to move · Enter shows how it reaches nls.ts · Shift+Enter opens the file · Esc back to the answer',
    )
    expect(html).toContain('<kbd')
  })

  it('offers no switch for tests when none depends on the file', () => {
    const list = dependents(2)
    const html = panel({
      ...list,
      rows: list.rows.map((row) => ({ ...row, test: false })),
      tests: 0,
    })
    expect(html).not.toContain('Hide tests')
  })
})
