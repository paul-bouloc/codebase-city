import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { FilterChip, FilterChips } from './FilterChip'
import { FloatingSelect } from './FloatingSelect'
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

describe('FloatingSelect', () => {
  it('is a closed listbox button named by its label and its value', () => {
    const html = renderToStaticMarkup(
      <FloatingSelect
        label="Period"
        options={[
          { value: 'today', label: 'Today' },
          { value: 'week', label: 'Last 7 days' },
        ]}
        value="week"
        onChange={() => {}}
      />,
    )
    expect(html).toContain('aria-haspopup="listbox"')
    expect(html).toContain('aria-expanded="false"')
    const ids = html.match(/aria-labelledby="([^"]+)"/)?.[1]?.split(' ') ?? []
    expect(ids).toHaveLength(2)
    expect(html).toMatch(new RegExp(`id="${ids[0]}"[^>]*>Period<`))
    expect(html).toMatch(new RegExp(`id="${ids[1]}"[^>]*>Last 7 days<`))
    expect(html).not.toContain('role="listbox"')
  })

  it('shows and selects nothing for a value outside its options', () => {
    const html = renderToStaticMarkup(
      <FloatingSelect
        label="Period"
        options={[
          { value: 'today', label: 'Today' },
          { value: 'week', label: 'Last 7 days' },
        ]}
        // A stale value, as a page could pass.
        value={'year' as 'today'}
        onChange={() => {}}
      />,
    )
    const valueId = html.match(/aria-labelledby="[^ ]+ ([^"]+)"/)?.[1]
    expect(html).toMatch(new RegExp(`id="${valueId}"[^>]*></span>`))
    expect(html).not.toContain('Today')
  })
})
