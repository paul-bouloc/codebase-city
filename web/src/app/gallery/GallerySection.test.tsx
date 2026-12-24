import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { GallerySection } from './GallerySection'
import { type GalleryCity, type GalleryPage, galleryQuery } from './gallery-api'

const NONE = { x: [], y: [], width: [], height: [] }
const LONG = 'some-organisation-name/a-really-long-repository-name-for-testing'

function city(repo: string, change: Partial<GalleryCity> = {}): GalleryCity {
  return {
    repo,
    featured: false,
    builtAt: new Date(Date.now() - 2 * 24 * 60 * 60_000 - 60_000),
    files: 4120,
    thumbnail: {
      languages: ['Python', 'CSS'],
      islandCount: 2,
      map: {
        islands: { x: [10, 200], y: [10, 10], width: [100, 100], height: [100, 100] },
        bridges: NONE,
        grounds: NONE,
        natures: [],
        side: 4,
        buildings: [],
        paints: [],
      },
    },
    ...change,
  }
}

const KEY = galleryQuery({ sort: 'popular', text: '' }).queryKey

function render(client: QueryClient): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <GallerySection returning onBuild={() => {}} />
    </QueryClientProvider>,
  )
}

function renderPages(pages: GalleryPage[]): string {
  const client = new QueryClient()
  client.setQueryData(KEY, { pages, pageParams: pages.map((_, i) => i * 8) })
  return render(client)
}

describe('GallerySection', () => {
  it('shows each city as one link', () => {
    const html = renderPages([
      { cities: [city('fastapi/fastapi', { featured: true }), city(LONG)], next: null },
    ])
    expect(html.match(/<a /g)).toHaveLength(2)
    expect(html).toContain('href="/fastapi/fastapi"')
    expect(html).toContain(`title="${LONG}"`)
    expect(html).toContain('4,120 files · analyzed 2 days ago')
    expect(html).toContain('aria-label="Top view of the fastapi city: 2 islands"')
    expect(html.match(/Featured/g)).toHaveLength(1)
    expect(html).toContain('Python')
    expect(html).toContain('2 cities shown')
    expect(html).toContain('aria-busy="false"')
  })

  it('holds the place of eight cards while it loads, its controls ready', () => {
    const html = render(new QueryClient())
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('Loading the gallery')
    expect(html).toContain('type="search"')
    expect(html).toContain('role="radiogroup"')
    expect(html).not.toContain('<a ')
  })

  it('invites to build the first city, without sort or filter', () => {
    const html = renderPages([{ cities: [], next: null }])
    expect(html).toContain('No cities yet. Be the first to build one.')
    expect(html).toContain('Build a city')
    expect(html).not.toContain('type="search"')
    expect(html).not.toContain('role="radiogroup"')
  })

  it('keeps the cards when the next page fails', () => {
    const client = new QueryClient()
    client
      .getQueryCache()
      .build(client, { queryKey: KEY })
      .setState({
        status: 'error',
        error: new Error('503'),
        data: { pages: [{ cities: [city('a/b')], next: 8 }], pageParams: [0] },
        fetchMeta: { fetchMore: { direction: 'forward' } },
      })
    const html = render(client)
    expect(html).toContain('href="/a/b"')
    expect(html).toContain('The gallery didn’t load.')
    expect(html).toContain('Try again')
    expect(html).toContain('type="search"')
  })
})
