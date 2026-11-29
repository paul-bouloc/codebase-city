import { describe, expect, it } from 'vitest'
import {
  backAround,
  languageColour,
  maintenanceBody,
  otherBuildAt,
  starCount,
  timeAgo,
} from './build-text'

describe('starCount', () => {
  it('rounds as GitHub does', () => {
    expect(starCount(0)).toBe('0 stars')
    expect(starCount(1)).toBe('1 star')
    expect(starCount(842)).toBe('842 stars')
    expect(starCount(69_800)).toBe('69.8k stars')
    expect(starCount(181_234)).toBe('181.2k stars')
    expect(starCount(1_200_000)).toBe('1.2m stars')
  })
})

describe('timeAgo', () => {
  const now = new Date('2026-11-28T10:00:00Z')
  const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000)

  it('counts seconds, minutes, then hours', () => {
    expect(timeAgo(ago(40), now)).toBe('40 seconds ago')
    expect(timeAgo(ago(0), now)).toBe('1 second ago')
    expect(timeAgo(ago(-5), now)).toBe('1 second ago')
    expect(timeAgo(ago(150), now)).toBe('3 minutes ago')
    expect(timeAgo(ago(7200), now)).toBe('2 hours ago')
  })
})

describe('backAround', () => {
  const now = new Date('2026-11-28T10:00:00Z')

  it('gives the time alone on the same day', () => {
    expect(backAround(new Date('2026-11-28T14:00:00Z'), now, 'Europe/Paris')).toBe('3:00 PM')
  })

  it('adds the day otherwise', () => {
    expect(backAround(new Date('2026-12-03T14:00:00Z'), now, 'Europe/Paris')).toBe('Dec 3, 3:00 PM')
  })
})

describe('otherBuildAt', () => {
  it('says whether the other build waits or runs', () => {
    expect(otherBuildAt('microsoft/vscode', null)).toBe('microsoft/vscode is in line')
    expect(otherBuildAt('microsoft/vscode', 'downloading')).toBe('microsoft/vscode is being built')
  })
})

describe('languageColour', () => {
  it('colours the languages the city knows', () => {
    expect(languageColour('Python')).toBe('python')
    expect(languageColour('TypeScript')).toBe('typescript')
    expect(languageColour('Rust')).toBe('other')
  })
})

describe('maintenanceBody', () => {
  const now = new Date('2026-11-28T10:00:00Z')

  it('gives the return time while it is to come', () => {
    expect(maintenanceBody(new Date('2026-11-28T14:00:00Z'), now, 'Europe/Paris')).toBe(
      'We expect to be back around 3:00 PM. Existing cities are still open.',
    )
  })

  it('says shortly without a time, or once it has passed', () => {
    const shortly = 'We’ll be back shortly. Existing cities are still open.'
    expect(maintenanceBody(null, now)).toBe(shortly)
    expect(maintenanceBody(new Date('2026-11-28T09:00:00Z'), now)).toBe(shortly)
  })
})
