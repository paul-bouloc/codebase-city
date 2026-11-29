import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AdminNav, type AdminNavItem } from './AdminNav'

const ITEMS: AdminNavItem[] = [
  { key: 'dashboard', href: '/admin', label: 'Dashboard', icon: 'dashboard' },
  { key: 'users', href: '/admin/users', label: 'Users', icon: 'users', count: '1,284' },
  {
    key: 'analyses',
    href: '/admin/analyses',
    label: 'Analyses',
    icon: 'analyses',
    count: '2 building',
  },
]

const render = () =>
  renderToStaticMarkup(
    <AdminNav
      items={ITEMS}
      current="users"
      publicHref="/"
      account={{ login: 'theo-marchand', role: 'Owner' }}
      onSignOut={() => {}}
    />,
  )

describe('AdminNav', () => {
  it('is the named administration navigation', () => {
    expect(render()).toContain('<nav aria-label="Administration"')
  })

  it('marks only the current page', () => {
    const html = render()
    expect(html.match(/aria-current="page"/g)).toHaveLength(1)
    expect(html).toMatch(/href="\/admin\/users" aria-current="page"/)
  })

  it('writes the counters next to their links', () => {
    const html = render()
    expect(html).toContain('1,284')
    expect(html).toContain('2 building')
  })

  it('hides the logo, whose name is written, and names the sign out button', () => {
    const html = render()
    expect(html).toContain('Codebase City')
    expect(html).toMatch(/<span aria-hidden="true"[^>]*><svg[^>]*role="img"/)
    expect(html).toContain('aria-label="Sign out"')
    expect(html).toContain('theo-marchand')
    expect(html).toContain('Owner')
  })
})
