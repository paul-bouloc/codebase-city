import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { type DenseColumn, DenseTable } from './DenseTable'
import styles from './DenseTable.module.css'

interface User {
  login: string
  analyses: number
}

const COLUMNS: DenseColumn<User>[] = [
  {
    key: 'login',
    header: 'User',
    width: 'minmax(0, 1fr)',
    firstSort: 'ascending',
    cell: (user) => user.login,
    title: (user) => user.login,
  },
  {
    key: 'analyses',
    header: 'Analyses',
    width: '96px',
    align: 'end',
    firstSort: 'descending',
    cell: (user) => user.analyses,
  },
  { key: 'actions', header: 'Actions', width: '80px', cell: () => '…' },
]

const USERS: User[] = [
  { login: 'theo-marchand', analyses: 12 },
  { login: 'ada', analyses: 3 },
]

const EMPTY = { title: 'No user matches “zz”', text: 'Try another login.' }

const render = (props: Partial<Parameters<typeof DenseTable<User>>[0]> = {}) =>
  renderToStaticMarkup(
    <DenseTable
      label="Users"
      columns={COLUMNS}
      rows={USERS}
      rowKey={(user) => user.login}
      empty={EMPTY}
      onSort={() => {}}
      {...props}
    />,
  )

describe('DenseTable', () => {
  it('is a named table with a header row and one row per user', () => {
    const html = render()
    expect(html).toContain('role="table" aria-label="Users"')
    expect(html.match(/role="row"/g)).toHaveLength(3)
    expect(html.match(/role="cell"/g)).toHaveLength(6)
    expect(html).toContain('title="theo-marchand"')
  })

  it('clips only the text cells, never a cell holding a control', () => {
    const html = render()
    const cells = [...html.matchAll(/role="cell" class="([^"]+)"/g)].map((match) =>
      match[1]?.split(' '),
    )
    // Per row: the login (text, cut), the count, the actions.
    expect(cells[0]).toContain(styles.truncate)
    expect(cells[1]).not.toContain(styles.truncate)
    expect(cells[2]).not.toContain(styles.truncate)
    // A sortable header cuts its label inside its button, not around it.
    const sortable = html.match(/aria-sort="[a-z]+" class="([^"]+)"/)?.[1]?.split(' ')
    expect(sortable).not.toContain(styles.truncate)
  })

  it('marks the sorted column and offers the other sortable ones', () => {
    const html = render({ sort: { column: 'analyses', direction: 'descending' } })
    expect(html).toMatch(
      /aria-sort="descending"[^>]*><button[^>]*><span[^>]*>Analyses<\/span><svg[^>]*lucide-chevron-down/,
    )
    expect(html).toMatch(
      /aria-sort="none"[^>]*><button[^>]*><span[^>]*>User<\/span><svg[^>]*lucide-arrow-down-up/,
    )
    expect(html.match(/aria-sort="none"/g)).toHaveLength(1)
    // The actions column is not sortable: no button, no `aria-sort`.
    expect(html.match(/aria-sort=/g)).toHaveLength(2)
    expect(html.match(/<button/g)).toHaveLength(2)
  })

  it('tints only the selected row', () => {
    const html = render({ selectedKey: 'ada' })
    const rows = [...html.matchAll(/role="row" class="([^"]+)"/g)].map((match) =>
      match[1]?.split(' '),
    )
    // The header, then theo-marchand, then ada.
    expect(rows[1]).not.toContain(styles.selected)
    expect(rows[2]).toContain(styles.selected)
  })

  it('keeps its name while loading and hides the skeletons', () => {
    const html = render({ status: 'loading' })
    expect(html).toContain('aria-label="Users" aria-busy="true"')
    expect(html).toContain('role="rowgroup" aria-hidden="true"')
    expect(html).not.toContain('theo-marchand')
  })

  it('keeps its status region mounted, so that an emptied table is announced', () => {
    expect(render()).toContain('<div role="status"></div>')
  })

  it('says why it is empty, in a status, without a pager', () => {
    const html = render({
      rows: [],
      footer: { range: '0 of 0', hasPrevious: false, hasNext: false, onPrevious() {}, onNext() {} },
    })
    expect(html).toMatch(/role="status"><div[^>]*><p[^>]*>No user matches/)
    expect(html).toContain('Try another login.')
    expect(html).not.toContain('Previous')
  })

  it('shows an error above the rows it still has, with a way to try again', () => {
    const html = render({
      status: 'error',
      error: { title: 'The users could not load', text: 'Nothing changed.', onRetry() {} },
    })
    expect(html.indexOf('Try again')).toBeLessThan(html.indexOf('role="table"'))
    expect(html).toContain('theo-marchand')
    expect(html).toContain('<div role="status"></div>')
  })

  it('drops the pager when the first rows failed to load', () => {
    const html = render({
      rows: [],
      status: 'error',
      error: { title: 'The users could not load', text: 'Nothing changed.', onRetry() {} },
      footer: {
        range: '1–8 of 23',
        hasPrevious: false,
        hasNext: true,
        onPrevious() {},
        onNext() {},
      },
    })
    expect(html).toContain('Try again')
    expect(html).not.toContain('Next')
  })

  it('blocks the pager buttons with no effect, keeping them focusable', () => {
    const footer = (hasPrevious: boolean, hasNext: boolean) => ({
      range: '1–2 of 2',
      hasPrevious,
      hasNext,
      onPrevious() {},
      onNext() {},
    })
    const blocked = (html: string) =>
      [...html.matchAll(/<button[^>]*aria-disabled="true"[^>]*>.*?<\/button>/g)].map((match) =>
        match[0].includes('Previous') ? 'Previous' : 'Next',
      )

    const first = render({ footer: footer(false, true) })
    expect(first).toContain('1–2 of 2')
    expect(first).not.toContain('disabled=""')
    expect(blocked(first)).toEqual(['Previous'])
    expect(blocked(render({ footer: footer(true, false) }))).toEqual(['Next'])
    expect(blocked(render({ status: 'loading', footer: footer(true, true) }))).toEqual([
      'Previous',
      'Next',
    ])
  })
})
