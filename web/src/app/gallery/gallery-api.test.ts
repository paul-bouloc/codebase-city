import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import {
  askedText,
  citiesOf,
  fetchGalleryPage,
  type GalleryCity,
  GalleryResponseError,
  galleryQuery,
  galleryUrl,
  keepFirstPages,
  readGalleryPage,
} from './gallery-api'

const RECTS = { x: [10], y: [20], width: [100], height: [50] }
const NONE = { x: [], y: [], width: [], height: [] }
const MAP = {
  islands: RECTS,
  bridges: NONE,
  grounds: RECTS,
  natures: ['tests'],
  side: 4,
  buildings: [12_020, 4],
  paints: ['g', 's'],
}
const CITY = {
  repo: 'acme/harbor',
  featured: true,
  builtAt: '2026-12-20T10:00:00Z',
  files: 2,
  thumbnail: { languages: ['Go'], islandCount: 1, map: MAP },
}

function city(repo: string): GalleryCity {
  return { repo, featured: false, builtAt: new Date(0), files: 1, thumbnail: null }
}

describe('readGalleryPage', () => {
  it('reads a page', () => {
    const page = readGalleryPage({ cities: [CITY], next: 8 })
    expect(page.next).toBe(8)
    expect(page.cities[0]).toEqual({ ...CITY, builtAt: new Date('2026-12-20T10:00:00Z') })
  })

  it('takes a city without a thumbnail', () => {
    const page = readGalleryPage({ cities: [{ ...CITY, thumbnail: null }], next: null })
    expect(page.cities[0]?.thumbnail).toBeNull()
  })

  it.each([
    ['no list', { next: null }],
    ['a page 0', { cities: [], next: 0 }],
  ])('refuses %s', (_, body) => {
    expect(() => readGalleryPage(body)).toThrow(GalleryResponseError)
  })

  it.each([
    ['a bad name', { repo: 'harbor' }],
    ['a bad date', { builtAt: 'yesterday' }],
    ['a negative count', { files: -1 }],
  ])('leaves out a city with %s, not the others', (_, change) => {
    const page = readGalleryPage({ cities: [{ ...CITY, ...change }, CITY], next: null })
    expect(page.cities.map(({ repo }) => repo)).toEqual(['acme/harbor'])
  })

  it('takes an unknown count of files', () => {
    const page = readGalleryPage({ cities: [{ ...CITY, files: null }], next: null })
    expect(page.cities[0]?.files).toBeNull()
  })

  it.each([
    ['uneven columns', { islands: { ...RECTS, width: [] } }],
    ['a ground without its nature', { natures: [] }],
    ['an unknown paint', { paints: ['g', 'z'] }],
    ['a building without its paint', { paints: ['g'] }],
    ['a step back', { buildings: [12_020, -4] }],
  ])('shows a city without its map with %s', (_, change) => {
    const thumbnail = { ...CITY.thumbnail, map: { ...MAP, ...change } }
    const page = readGalleryPage({ cities: [{ ...CITY, thumbnail }], next: null })
    expect(page.cities[0]?.repo).toBe('acme/harbor')
    expect(page.cities[0]?.thumbnail).toBeNull()
  })
})

describe('galleryUrl', () => {
  it('names only what differs from the defaults', () => {
    expect(galleryUrl({ sort: 'popular', text: '' }, 0)).toBe('/api/gallery')
    expect(galleryUrl({ sort: 'recent', text: 'a/b c' }, 8)).toBe(
      '/api/gallery?sort=recent&q=a%2Fb+c&offset=8',
    )
  })

  it('never asks for more text than the server takes', () => {
    expect(askedText('  flask ')).toBe('flask')
    expect(askedText('a'.repeat(300))).toHaveLength(100)
  })

  it('asks for the repository of a pasted address', () => {
    expect(askedText('https://github.com/pallets/flask/')).toBe('pallets/flask')
    expect(askedText('github.com/pallets/flask.git')).toBe('pallets/flask')
    expect(askedText('pallets/')).toBe('pallets/')
  })
})

describe('fetchGalleryPage', () => {
  it('fails on any other answer', async () => {
    const answer = async () => new Response('{}', { status: 503 })
    await expect(
      fetchGalleryPage({ sort: 'popular', text: '' }, 0, undefined, answer),
    ).rejects.toThrow('answered 503')
  })
})

describe('keepFirstPages', () => {
  it('keeps one page of each list, out of date', () => {
    const client = new QueryClient()
    const { queryKey } = galleryQuery({ sort: 'recent', text: '' })
    const pages = [
      { cities: [city('a/a')], next: 8 },
      { cities: [city('b/b')], next: null },
    ]
    client.setQueryData(queryKey, { pages, pageParams: [0, 8] })
    keepFirstPages(client)
    expect(client.getQueryData(queryKey)).toEqual({ pages: [pages[0]], pageParams: [0] })
    expect(client.getQueryState(queryKey)?.dataUpdatedAt).toBe(0)
  })
})

describe('citiesOf', () => {
  it('shows a city that two pages hold once, at its first place', () => {
    const pages = [
      { cities: [city('a/a'), city('b/b')], next: 2 },
      { cities: [city('b/b'), city('c/c')], next: null },
    ]
    expect(citiesOf(pages).map(({ repo }) => repo)).toEqual(['a/a', 'b/b', 'c/c'])
  })
})
