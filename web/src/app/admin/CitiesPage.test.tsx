import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { ToastProvider } from '../../ui/feedback/ToastProvider'
import { CitiesPage } from './CitiesPage'
import { type AdminCity, type CitiesList, citiesQuery, featuredQuery } from './cities-api'

const NOW = new Date('2026-11-29T16:00:00Z')
const MB = 1024 * 1024

function city(repo: string, fields: Partial<AdminCity> = {}): AdminCity {
  return {
    repo,
    commits: [{ sha: 'a1b2c3d'.padEnd(40, '0'), committedAt: NOW, bytes: 2.2 * MB }],
    bytes: 2.2 * MB,
    views: 4812,
    lastViewedAt: new Date('2026-11-29T15:58:00Z'),
    featuredRank: null,
    hidden: false,
    ...fields,
  }
}

function render(page: CitiesList | null, featured: string[] = []): string {
  const client = new QueryClient()
  if (page) {
    client.setQueryData(citiesQuery({ shown: 'all', search: '', page: 1 }).queryKey, page)
  }
  client.setQueryData(featuredQuery().queryKey, featured)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter>
          <CitiesPage now={NOW} />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

const PAGE: CitiesList = {
  total: 2410,
  page: 1,
  pageSize: 25,
  stored: 2410,
  storedBytes: 1.8 * 1024 * MB,
  cities: [
    city('microsoft/vscode', {
      featuredRank: 1,
      commits: [
        { sha: 'a1b2c3d'.padEnd(40, '0'), committedAt: NOW, bytes: MB },
        { sha: 'b'.repeat(40), committedAt: NOW, bytes: MB },
        { sha: 'c'.repeat(40), committedAt: NOW, bytes: 0.2 * MB },
      ],
    }),
    city('acme/quiet', { hidden: true, views: 0, lastViewedAt: null }),
  ],
}

describe('CitiesPage', () => {
  it('lists the cities as the mockup does', () => {
    const html = render(PAGE, ['microsoft/vscode', 'fastapi/fastapi'])
    expect(html).toContain('>Cities</h1>')
    expect(html).toContain('Every stored city')
    expect(html).toContain('placeholder="Search a repository"')
    expect(html).toContain('role="radiogroup"')
    expect(html).toContain('2,410 cities · 1.8 GB')
    expect(html).toContain('aria-label="Cities"')
    // The row of a featured city with older commits.
    expect(html).toContain('href="/microsoft/vscode"')
    expect(html).toContain('a1b2c3d · latest')
    expect(html).toContain('aria-label="Show the 3 stored commits"')
    expect(html).toContain('+2 older')
    expect(html).toContain('2.2 MB')
    expect(html).toContain('4,812')
    expect(html).toContain('2 min ago')
    expect(html).toMatch(/aria-pressed="true" aria-label="Featured: microsoft\/vscode"/)
    expect(html).toContain('#1')
    expect(html).toContain('aria-label="Rebuild microsoft/vscode"')
    expect(html).toContain('aria-label="Purge microsoft/vscode…"')
    // A hidden city nobody opened.
    expect(html).toMatch(
      /role="switch" aria-checked="true" aria-label="Hidden from the gallery: acme\/quiet"/,
    )
    expect(html).toContain('Never')
    expect(html).toContain('1–25 of 2,410')
  })

  it('shows the featured order above, only once there is one', () => {
    const html = render(PAGE, ['microsoft/vscode', 'fastapi/fastapi'])
    expect(html).toContain('Featured order</h2>')
    expect(html).toContain('Star a city below to add it.')
    expect(html).toContain('aria-label="Featured order"')
    expect(html).toContain('Move fastapi/fastapi later, already last')
    expect(render(PAGE, [])).not.toContain('Featured order</h2>')
  })

  it('loads under its real header, then says when nothing is stored', () => {
    const loading = render(null)
    expect(loading).toContain('aria-busy="true"')
    expect(loading).toContain('aria-label="Cities"')
    const empty = render({ ...PAGE, total: 0, stored: 0, storedBytes: 0, cities: [] })
    expect(empty).toContain('No cities stored yet')
    expect(empty).toContain('0 cities · 0 B')
  })
})
