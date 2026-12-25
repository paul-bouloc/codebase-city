import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'
import { ToastProvider } from '../../ui/feedback/ToastProvider'
import { AdminRoutes } from './AdminRoutes'
import { AdminNotFoundError, adminMeQuery, auditQuery } from './admin-api'

const ME = { login: 'harbor-admin', avatarUrl: null, users: 12, building: 1, cities: 40 }

function render(path: string, setUp: (client: QueryClient) => void): string {
  const client = new QueryClient()
  setUp(client)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="admin/*" element={<AdminRoutes />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

function refused(client: QueryClient) {
  client
    .getQueryCache()
    .build(client, { queryKey: adminMeQuery().queryKey })
    .setState({ status: 'error', error: new AdminNotFoundError('404') })
}

function admin(client: QueryClient) {
  client.setQueryData(adminMeQuery().queryKey, ME)
  client.setQueryData(
    auditQuery({ search: '', action: '', by: { kind: 'anyone' }, days: 7, page: 1 }).queryKey,
    { total: 0, page: 1, pageSize: 25, lines: [], actors: [] },
  )
}

describe('AdminRoutes', () => {
  it('shows the public 404 to anyone but an administrator', () => {
    const html = render('/admin/audit', refused)
    expect(html).toContain('Nothing on this island.')
    expect(html).not.toContain('Administration')
    expect(html).not.toContain('Audit log')
  })

  it('shows nothing of the admin before the server answers', () => {
    const html = render('/admin/audit', () => {})
    expect(html).toContain('aria-busy="true"')
    expect(html).not.toContain('Administration')
    expect(html).not.toContain('Nothing on this island.')
  })

  it('frames the page for an administrator, its section current', () => {
    const html = render('/admin/audit', admin)
    expect(html).toContain('aria-label="Administration"')
    expect(html).toContain('harbor-admin')
    expect(html).toContain('Owner')
    expect(html).toMatch(/href="\/admin\/audit"[^>]*aria-current="page"/)
    expect(html).toContain('<h1')
    expect(html).toContain('href="/admin/settings"')
    expect(html).toContain('href="/admin/users"')
    expect(html).toContain('href="/admin/analyses"')
    expect(html).toContain('1 building')
    expect(html).toContain('href="/admin/cities"')
    expect(html).toContain('>40<')
    expect(html).toMatch(/href="\/admin"(?![^>]*aria-current)/)
  })

  it('keeps the page when a later check of the rights fails', () => {
    const failing = (error: Error) => (client: QueryClient) => {
      admin(client)
      client.getQueryCache().find({ queryKey: adminMeQuery().queryKey })?.setState({
        status: 'error',
        error,
      })
    }
    expect(render('/admin/audit', failing(new Error('503')))).toContain('harbor-admin')
    // Unless the answer is that they are gone.
    expect(render('/admin/audit', failing(new AdminNotFoundError('404')))).toContain(
      'Nothing on this island.',
    )
  })

  it('opens on the dashboard', () => {
    const html = render('/admin', admin)
    expect(html).toMatch(/href="\/admin"[^>]*aria-current="page"/)
    expect(html).toContain('>Dashboard</h1>')
  })

  it('opens the settings, their section current', () => {
    const html = render('/admin/settings', admin)
    expect(html).toMatch(/href="\/admin\/settings"[^>]*aria-current="page"/)
    expect(html).toContain('>Settings</h1>')
  })

  it('shows the public 404 for an unknown admin page', () => {
    const html = render('/admin/nowhere', admin)
    expect(html).toContain('Nothing on this island.')
    expect(html).not.toContain('aria-label="Administration"')
  })

  it('says when the admin could not be loaded', () => {
    const html = render('/admin/audit', (client) =>
      client
        .getQueryCache()
        .build(client, { queryKey: adminMeQuery().queryKey })
        .setState({ status: 'error', error: new Error('503') }),
    )
    expect(html).toContain('The admin couldn’t be loaded.')
    expect(html).toContain('Try again')
  })
})
