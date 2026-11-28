import { describe, expect, it } from 'vitest'
import { heroCaption } from './hero-city'

describe('heroCaption', () => {
  it('counts the files and islands of the city', () => {
    expect(heroCaption(3049, 14)).toBe('3,049 files · 14 islands')
    expect(heroCaption(1, 1)).toBe('1 file · 1 island')
  })
})
