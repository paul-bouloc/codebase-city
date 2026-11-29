import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'
import { ToastProvider } from '../../ui/feedback/ToastProvider'
import { UserPage } from './UserPage'
import {
  type UserDetail,
  type UserHistory,
  UserNotFoundError,
  userHistoryQuery,
  userQuery,
} from './users-api'

const NOW = new Date('2026-11-29T16:00:00Z')

const LENA: UserDetail = {
  user: {
    login: 'lena-okafor',
    githubId: 48213377,
    avatarUrl: null,
    signedUpAt: new Date('2026-03-04T12:00:00Z'),
    lastSeenAt: new Date('2026-11-29T14:00:00Z'),
    today: 3,
    limit: 10,
    customQuota: null,
    total: 61,
    cpuMs: 18 * 60_000,
    blocked: false,
  },
  defaultQuota: 10,
  block: null,
}

const HISTORY: UserHistory = {
  total: 61,
  page: 1,
  pageSize: 25,
  analyses: [
    {
      id: 2,
      repo: 'microsoft/vscode',
      sha: 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0',
      queuedAt: new Date('2026-11-29T10:42:00Z'),
      state: 'done',
      error: null,
      durationMs: 151_000,
      cost: 2,
      charged: true,
    },
    {
      id: 1,
      repo: 'django/django',
      sha: 'b1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0',
      queuedAt: new Date('2026-10-28T10:42:00Z'),
      state: 'cancelled',
      error: null,
      durationMs: null,
      cost: 0,
      charged: true,
    },
  ],
}

function render(detail: UserDetail | 'unknown' | 'failed' | null, history = HISTORY): string {
  const client = new QueryClient()
  const key = userQuery('lena-okafor').queryKey
  if (detail === 'unknown' || detail === 'failed') {
    client
      .getQueryCache()
      .build(client, { queryKey: key })
      .setState({
        status: 'error',
        error: detail === 'unknown' ? new UserNotFoundError('gone') : new Error('down'),
      })
  } else if (detail) {
    client.setQueryData(key, detail)
  }
  client.setQueryData(userHistoryQuery('lena-okafor', 1).queryKey, history)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/admin/users/lena-okafor']}>
          <Routes>
            <Route path="/admin/users/:login" element={<UserPage now={NOW} timeZone="UTC" />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('UserPage', () => {
  it('shows who, how much, the quota and the history', () => {
    const html = render(LENA)
    expect(html).toContain('aria-label="Breadcrumb"')
    expect(html).toContain('href="/admin/users"')
    expect(html).toContain('lena-okafor</h1>')
    expect(html).toContain('Usage, quota and access for one user')
    expect(html).toContain('GitHub id 48213377 · signed up Mar 4, 2026 · last seen 2 h ago')
    expect(html).toContain('href="https://github.com/lena-okafor"')
    expect(html).toContain('Reset today’s usage')
    expect(html).toContain('Block…')
    expect(html).toContain('3 of 10')
    expect(html).toContain('Last 90 days')
    expect(html).toContain('18 min')
    expect(html).toContain('>Daily quota</h2>')
    expect(html).toContain('Default (10 per day, from Settings)')
    expect(html).toContain('type="radio"')
    expect(html).toContain('per day · 0 to 200')
    // The field's range is read with it.
    const hint = html.match(/<span id="([^"]+)"[^>]*>per day · 0 to 200/)?.[1]
    expect(html).toContain(`aria-describedby="${hint}"`)
    expect(html).toContain('Save quota')
    expect(html).toContain('61 analyses · newest first')
    expect(html).toContain('href="/admin/analyses/2"')
    expect(html).toContain('microsoft/vscode')
    expect(html).toContain('a1b2c3d')
    expect(html).toContain('Today 10:42 AM')
    expect(html).toContain('2:31')
    expect(html).toContain('refunded')
    expect(html).toContain('1–25 of 61')
    expect(html).not.toContain('role="note"')
  })

  it('says who blocked the user, and why', () => {
    const html = render({
      ...LENA,
      user: { ...LENA.user, blocked: true },
      block: {
        at: new Date('2026-10-29T16:15:00Z'),
        by: 'theo-marchand',
        reason: 'Scripted builds of 40 forks.',
      },
    })
    expect(html).toContain('role="note"')
    expect(html).toContain('Blocked Oct 29, 4:15 PM by theo-marchand.')
    expect(html).toContain('Reason (only visible here):')
    expect(html).toContain('<q>Scripted builds of 40 forks.</q>')
    expect(html).toContain('Unblock')
    expect(html).not.toContain('Block…')
  })

  it('names a login nobody holds', () => {
    const html = render('unknown')
    expect(html).toContain('No user named “lena-okafor”')
    expect(html).toContain('Back to users')
  })

  it('offers to try again', () => {
    const html = render('failed')
    expect(html).toContain('This user couldn’t be loaded.')
    expect(html).toContain('Try again')
  })

  it('waits', () => {
    expect(render(null)).toContain('aria-busy="true"')
  })
})
