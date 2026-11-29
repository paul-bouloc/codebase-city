import { describe, expect, it } from 'vitest'
import { matchesSearch, passesChips, toggleChip } from './table-filter'

describe('matchesSearch', () => {
  it('matches part of any text, whatever the case and accents', () => {
    expect(matchesSearch('march', 'theo-marchand')).toBe(true)
    expect(matchesSearch('THÉO', 'theo-marchand')).toBe(true)
    expect(matchesSearch('fastapi', 'tiangolo', 'fastapi/fastapi')).toBe(true)
    expect(matchesSearch('django', 'tiangolo', 'fastapi/fastapi')).toBe(false)
  })

  it('matches everything while the field is empty or blank', () => {
    expect(matchesSearch('', 'anything')).toBe(true)
    expect(matchesSearch('   ', 'anything')).toBe(true)
  })

  it('keeps plain characters that are not accents', () => {
    expect(matchesSearch('^', 'abc')).toBe(false)
    expect(matchesSearch('`', 'abc')).toBe(false)
    expect(matchesSearch('^', 'a^b')).toBe(true)
  })

  it('ignores the spaces around the query', () => {
    expect(matchesSearch('  theo ', 'theo-marchand')).toBe(true)
  })
})

describe('status chips', () => {
  const all = ['queued', 'building', 'done', 'failed'] as const

  it('presses and releases a chip, in the order of the chips', () => {
    const one = toggleChip([], 'failed', all)
    const two = toggleChip(one, 'queued', all)
    expect(two).toEqual(['queued', 'failed'])
    expect(toggleChip(two, 'failed', all)).toEqual(['queued'])
  })

  it('shows every row when no chip is pressed', () => {
    expect(passesChips([], 'done')).toBe(true)
    expect(passesChips(['failed'], 'done')).toBe(false)
    expect(passesChips(['failed', 'done'], 'done')).toBe(true)
  })
})
