import { describe, expect, it } from 'vitest'
import { readPhoto } from './photo'

const BODY = {
  repo: 'microsoft/vscode',
  state: 'building',
  stage: 'analyzing',
  failure: null,
  limit: null,
  cancelledBy: null,
  position: null,
  queuedAt: '2026-11-30T10:00:00Z',
  startedAt: '2026-11-30T10:00:05Z',
  finishedAt: null,
  live: null,
}

describe('readPhoto', () => {
  it('reads what the analysis costs its launcher', () => {
    expect(readPhoto({ ...BODY, cost: 5, refunded: false }).cost).toBe(5)
  })

  it('reads no cost for anyone else', () => {
    const photo = readPhoto(BODY)
    expect(photo.cost).toBeNull()
    expect(photo.refunded).toBeNull()
  })
})
