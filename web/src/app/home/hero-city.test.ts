import { describe, expect, it } from 'vitest'
import type { AnalysisResult } from '../../data/generated/AnalysisResult'
import { heroCaption, wantsHeroCity } from './hero-city'

function result(files: number, islands: number) {
  return {
    files: { dir: new Array(files).fill(0) },
    islands: { dir: new Array(islands).fill(0) },
  } as unknown as AnalysisResult
}

describe('heroCaption', () => {
  it('counts the files and islands of the city', () => {
    expect(heroCaption(result(3049, 14))).toBe('3,049 files · 14 islands')
    expect(heroCaption(result(1, 1))).toBe('1 file · 1 island')
  })
})

describe('wantsHeroCity', () => {
  it('leaves the sea to a visitor saving data', () => {
    expect(wantsHeroCity({ connection: { saveData: true } } as unknown as Navigator)).toBe(false)
  })
})
