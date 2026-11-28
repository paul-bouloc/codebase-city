import { describe, expect, it } from 'vitest'
import { signInHref, signInOutcome, withoutOutcome } from './sign-in'

describe('signInOutcome', () => {
  it('reads what the server says', () => {
    expect(signInOutcome('?signin=cancelled')).toBe('cancelled')
    expect(signInOutcome('?x=1&signin=failed')).toBe('failed')
    expect(signInOutcome('')).toBeNull()
    expect(signInOutcome('?signin=ok')).toBeNull()
  })

  it('leaves the rest of the query', () => {
    expect(withoutOutcome('?signin=failed')).toBe('')
    expect(withoutOutcome('?x=1&signin=failed')).toBe('?x=1')
  })
})

describe('signInHref', () => {
  it('comes back to the same page, selection included', () => {
    expect(signInHref({ pathname: '/pallets/flask', search: '', hash: '#file=src/app.py' })).toBe(
      '/api/auth/github?return_to=%2Fpallets%2Fflask%23file%3Dsrc%2Fapp.py',
    )
  })

  it('drops an earlier outcome', () => {
    expect(signInHref({ pathname: '/', search: '?signin=cancelled', hash: '' })).toBe(
      '/api/auth/github?return_to=%2F',
    )
  })
})
