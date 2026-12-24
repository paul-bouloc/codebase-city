import { describe, expect, it } from 'vitest'
import { scrollKey } from './scroll-key'

const at = (pathname: string, hash: string, key: string) => ({
  pathname,
  search: '',
  hash,
  state: null,
  key,
  unstable_mask: undefined,
})

describe('scrollKey', () => {
  it('tells apart the pages loaded one after the other in a tab', () => {
    expect(scrollKey(at('/', '', 'default'))).not.toBe(scrollKey(at('/', '#gallery', 'default')))
  })

  it('stays the same when a page is loaded again', () => {
    expect(scrollKey(at('/', '#gallery', 'default'))).toBe('/#gallery')
  })

  it('keeps the key of a page the router opened', () => {
    expect(scrollKey(at('/', '#gallery', 'k3j2'))).toBe('k3j2')
  })
})
