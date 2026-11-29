import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { ToastProvider } from '../../ui/feedback/ToastProvider'
import { UsersPage, userMenuItems } from './UsersPage'
import { type AdminUser, type UsersPage as Page, usersQuery } from './users-api'

const NOW = new Date('2026-11-29T16:00:00Z')

function user(login: string, fields: Partial<AdminUser> = {}): AdminUser {
  return {
    login,
    githubId: login.length,
    avatarUrl: null,
    signedUpAt: new Date('2026-04-17T12:00:00Z'),
    lastSeenAt: new Date('2026-11-29T10:00:00Z'),
    today: 3,
    limit: 10,
    customQuota: null,
    total: 152,
    cpuMs: 68 * 60_000,
    blocked: false,
    ...fields,
  }
}

const FIRST = { search: '', status: 'all', sort: 'today', descending: true, page: 1 } as const

function render(page: Page | null): string {
  const client = new QueryClient()
  const key = usersQuery(FIRST).queryKey
  if (page) {
    client.setQueryData(key, page)
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter>
          <UsersPage now={NOW} timeZone="UTC" />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('UsersPage', () => {
  it('lists the users as the mockup does', () => {
    const html = render({
      total: 1284,
      page: 1,
      pageSize: 25,
      users: [
        user('li-wei-chen', { today: 10 }),
        user('lena-okafor', { customQuota: 25, limit: 25, blocked: true }),
      ],
    })
    expect(html).toContain('>Users</h1>')
    expect(html).toContain('Everyone who signed in with GitHub')
    expect(html).toContain('placeholder="Search by login"')
    expect(html).toContain('1,284 users · sorted by analyses today')
    expect(html).toContain('Total and CPU: last 90 days')
    expect(html).toContain('aria-label="Users"')
    for (const header of ['User', 'Signed up', 'Last seen', 'Today', 'Total', 'CPU', 'Quota']) {
      expect(html).toContain(`>${header}<`)
    }
    expect(html).toContain('href="/admin/users/li-wei-chen"')
    expect(html).toContain('Apr 17, 2026')
    expect(html).toContain('6 h ago')
    // At the limit: in bold, never in red.
    expect(html).toContain('<strong>10</strong>')
    expect(html).toContain('1 h 08 min')
    expect(html).toContain('default (10)')
    expect(html).toMatch(/class="[^"]*custom[^"]*">custom \(25\)/)
    expect(html).toContain('aria-label="Actions for lena-okafor"')
    expect(html).toContain('aria-sort="descending"')
    expect(html).toContain('1–25 of 1,284')
  })

  it('waits under the real header', () => {
    const html = render(null)
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('aria-label="Users"')
  })

  it('says when nobody is there', () => {
    const html = render({ total: 0, page: 1, pageSize: 25, users: [] })
    expect(html).toContain('No users here')
  })
})

describe('userMenuItems', () => {
  const act = { block: () => {}, unblock: () => {}, reset: () => {}, quota: () => {} }

  it('offers the actions of the user’s page', () => {
    const labels = userMenuItems(user('lena-okafor'), act).map((item) => item.label)
    expect(labels).toEqual(['Block…', 'Reset today’s usage', 'Change quota', 'GitHub profile'])
    const blocked = userMenuItems(user('lena-okafor', { blocked: true }), act)
    expect(blocked[0]?.label).toBe('Unblock')
    expect(blocked[3]).toMatchObject({ href: 'https://github.com/lena-okafor', external: true })
  })
})
