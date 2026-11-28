import { describe, expect, it } from 'vitest'
import { INTENT_MS, keepBuildIntent, takeBuildIntent } from './build-intent'

function memory() {
  const items = new Map<string, string>()
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
    size: () => items.size,
  }
}

describe('build intent', () => {
  it('is taken back once for the same repository, whatever its case', () => {
    const store = memory()
    keepBuildIntent('Pallets/Flask', 1000, store)
    expect(takeBuildIntent('pallets/flask', 2000, store)).toBe(true)
    expect(takeBuildIntent('pallets/flask', 2000, store)).toBe(false)
  })

  it('is lost on another repository, and gone afterwards', () => {
    const store = memory()
    keepBuildIntent('pallets/flask', 1000, store)
    expect(takeBuildIntent('pallets/click', 2000, store)).toBe(false)
    expect(store.size()).toBe(0)
  })

  it('lasts ten minutes', () => {
    const store = memory()
    keepBuildIntent('a/b', 0, store)
    expect(takeBuildIntent('a/b', INTENT_MS, store)).toBe(true)
    keepBuildIntent('a/b', 0, store)
    expect(takeBuildIntent('a/b', INTENT_MS + 1, store)).toBe(false)
  })

  it('ignores what it did not write', () => {
    const store = memory()
    store.setItem('codebase-city:build-intent', 'not json')
    expect(takeBuildIntent('a/b', 0, store)).toBe(false)
    store.setItem('codebase-city:build-intent', '{"repo":"a/b","at":"soon"}')
    expect(takeBuildIntent('a/b', 0, store)).toBe(false)
  })

  it('does nothing without storage', () => {
    keepBuildIntent('a/b', 0, null)
    expect(takeBuildIntent('a/b', 0, null)).toBe(false)
  })
})
