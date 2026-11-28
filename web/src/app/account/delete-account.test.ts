import { describe, expect, it } from 'vitest'
import { deleteOutcome } from './delete-account'

describe('deleteOutcome', () => {
  it('tells a deletion from an ended session and a failure', () => {
    expect(deleteOutcome(204)).toBe('deleted')
    expect(deleteOutcome(401)).toBe('signed-out')
    for (const status of [403, 429, 500, 503]) {
      expect(deleteOutcome(status)).toBe('failed')
    }
  })
})
