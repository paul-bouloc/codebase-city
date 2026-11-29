import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { AuditPage } from './AuditPage'
import { type AuditLine, auditQuery, type AuditPage as Page } from './admin-api'

const FIRST = { search: '', action: '', by: { kind: 'anyone' }, days: 7, page: 1 } as const

function line(id: number, fields: Partial<AuditLine>): AuditLine {
  return {
    id,
    at: new Date('2026-10-29T16:15:00Z'),
    by: null,
    action: 'old_commit_removed',
    target: null,
    user: null,
    before: null,
    after: null,
    detail: null,
    note: null,
    ...fields,
  }
}

function render(page: Page | null): string {
  const client = new QueryClient()
  if (page) {
    client.setQueryData(auditQuery(FIRST).queryKey, page)
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AuditPage timeZone="UTC" />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('AuditPage', () => {
  it('lists the lines as the mockup does', () => {
    const html = render({
      total: 64,
      page: 1,
      pageSize: 25,
      actors: ['harbor-admin'],
      lines: [
        line(2, {
          by: 'harbor-admin',
          action: 'user_blocked',
          user: 'lena-okafor',
          before: 'Active',
          after: 'Blocked',
          note: 'Scripted builds',
        }),
        line(1, {
          target: 'expressjs/express · 2d9f4a0',
          before: 'Stored',
          after: 'deleted',
          detail: 'limit 3',
        }),
      ],
    })
    expect(html).toContain('Audit log')
    expect(html).toContain('Every change made from here, and by the system')
    expect(html).toContain('aria-label="Audit log"')
    for (const header of ['Date', 'By', 'Action', 'Target', 'Before → after']) {
      expect(html).toContain(header)
    }
    expect(html).toContain('Oct 29, 4:15 PM')
    expect(html).toContain('lena-okafor')
    expect(html).toContain('Active → Blocked · “Scripted builds”')
    expect(html).toContain('system')
    expect(html).toContain('Old commit removed')
    expect(html).toContain('expressjs/express · 2d9f4a0')
    expect(html).toContain('Stored → deleted · limit 3')
    expect(html).toContain('1–25 of 64 in the last 7 days')
    expect(html).toContain('placeholder="Search a target"')
    expect(html).toContain('Last 7 days')
  })

  it('says when nothing was logged, and offers a longer period', () => {
    const html = render({ total: 0, page: 1, pageSize: 25, actors: [], lines: [] })
    expect(html).toContain('Nothing logged in the last 7 days.')
    expect(html).toContain('Try a longer period.')
    expect(html).toContain('Last 12 months')
  })

  it('waits for the first page', () => {
    expect(render(null)).toContain('aria-busy="true"')
  })
})
