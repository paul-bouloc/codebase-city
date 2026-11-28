import { describe, expect, it } from 'vitest'
import { fullName, repoName } from './repo-name'

describe('repoName', () => {
  it('keeps names GitHub allows', () => {
    expect(repoName('expressjs', 'express')).toEqual({ owner: 'expressjs', repo: 'express' })
    expect(repoName('my-org', 'my_repo.js')).toEqual({ owner: 'my-org', repo: 'my_repo.js' })
    expect(fullName({ owner: 'my-org', repo: 'my_repo.js' })).toBe('my-org/my_repo.js')
  })

  it('refuses what the server refuses', () => {
    for (const [owner, repo] of [
      ['', 'express'],
      ['expressjs', ''],
      [undefined, 'express'],
      ['own_er', 'repo'],
      ['owner', '..'],
      ['owner', '.'],
      ['owner', 're po'],
      ['owner', 'répo'],
      ['a'.repeat(40), 'repo'],
      ['owner', 'r'.repeat(101)],
    ] as const) {
      expect(repoName(owner, repo), `${owner}/${repo}`).toBeNull()
    }
  })
})
