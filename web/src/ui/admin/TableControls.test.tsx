import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { FilterChip, FilterChips } from './FilterChip'
import { TableSearch } from './TableSearch'

describe('TableSearch', () => {
  it('is a search box named by its placeholder', () => {
    const html = renderToStaticMarkup(
      <TableSearch placeholder="Search by login" value="" onChange={() => {}} />,
    )
    expect(html).toContain('type="search"')
    expect(html).toContain('aria-label="Search by login"')
    expect(html).toContain('placeholder="Search by login"')
  })
})

describe('FilterChips', () => {
  it('groups toggle buttons that say whether they are pressed', () => {
    const html = renderToStaticMarkup(
      <FilterChips label="Status">
        <FilterChip pressed onChange={() => {}}>
          Failed
        </FilterChip>
        <FilterChip pressed={false} onChange={() => {}}>
          Done
        </FilterChip>
      </FilterChips>,
    )
    expect(html).toContain('role="group" aria-label="Status"')
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain('aria-pressed="false"')
  })
})
