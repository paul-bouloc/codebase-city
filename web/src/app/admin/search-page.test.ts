import { describe, expect, it } from 'vitest'
import { pageFor } from './search-page'

describe('pageFor', () => {
  it('keeps the page of the search in force', () => {
    expect(pageFor({ search: 'le', page: 3 }, 'le')).toBe(3)
  })

  it('starts a new search at its first page', () => {
    // Next pressed while "ab" was still settling: the page was of the old search.
    expect(pageFor({ search: 'a', page: 2 }, 'ab')).toBe(1)
  })
})
