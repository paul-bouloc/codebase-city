import { describe, expect, it } from 'vitest'
import { buildHref, cardLanguages, cardMeta, mapLabel, shownLine } from './gallery-text'

const NOW = new Date('2026-12-24T12:00:00Z')

describe('the words of a card', () => {
  it('counts the files and dates the analysis', () => {
    const builtAt = new Date('2026-12-22T11:00:00Z')
    expect(cardMeta({ files: 15_212, builtAt }, NOW)).toBe('15,212 files · analyzed 2 days ago')
    expect(cardMeta({ files: 1, builtAt: NOW }, NOW)).toBe('1 file · analyzed just now')
    expect(cardMeta({ files: null, builtAt: NOW }, NOW)).toBe('analyzed just now')
  })

  it('names the view after the repository', () => {
    expect(mapLabel('expressjs/express', 5)).toBe('Top view of the express city: 5 islands')
    expect(mapLabel('a/b', 1)).toBe('Top view of the b city: 1 island')
  })

  it('knows the languages the interface colours', () => {
    expect(cardLanguages(['Go', 'CSS', 'Other'])).toEqual(['go', 'css', 'other'])
  })
})

describe('buildHref', () => {
  it('leads to the repository typed', () => {
    expect(buildHref('pallets/flask')).toBe('/pallets/flask')
    expect(buildHref('https://github.com/pallets/flask/')).toBe('/pallets/flask')
  })

  it('leads nowhere from a word', () => {
    expect(buildHref('flask')).toBeNull()
    expect(buildHref('pallets/')).toBeNull()
  })
})

describe('shownLine', () => {
  it('says how many cities are shown', () => {
    expect(shownLine('popular', 8, true)).toBe('Gallery, popular: 8 cities shown, more below')
    expect(shownLine('recent', 1, false)).toBe('Gallery, recent: 1 city shown')
  })
})
