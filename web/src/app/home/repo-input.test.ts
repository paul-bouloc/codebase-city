import { describe, expect, it } from 'vitest'
import { readRepoInput } from './repo-input'

const express = { owner: 'expressjs', repo: 'express' }

describe('readRepoInput', () => {
  it('reads every format the field accepts', () => {
    for (const text of [
      'https://github.com/expressjs/express',
      'http://github.com/expressjs/express',
      'https://www.github.com/expressjs/express',
      'github.com/expressjs/express',
      'GitHub.com/expressjs/express',
      'expressjs/express',
      'expressjs/express/',
      'expressjs/express.git',
      'https://github.com/expressjs/express.git',
      '  github.com/expressjs/express/  ',
      'https://github.com/expressjs/express?tab=readme#install',
    ]) {
      expect(readRepoInput(text), text).toEqual({ name: express, branch: null })
    }
  })

  it('keeps the branch of a tree or blob address', () => {
    expect(readRepoInput('github.com/fastapi/fastapi/tree/0.115-fixes')).toEqual({
      name: { owner: 'fastapi', repo: 'fastapi' },
      branch: '0.115-fixes',
    })
    expect(
      readRepoInput('https://github.com/expressjs/express/blob/master/lib/express.js'),
    ).toEqual({ name: express, branch: 'master/lib/express.js' })
    expect(readRepoInput('expressjs/express/tree/release/v2/')?.branch).toBe('release/v2')
    expect(readRepoInput('expressjs/express/tree/%E0')?.branch).toBe('%E0')
  })

  it('refuses other hosts, other pages and bad names', () => {
    for (const text of [
      '',
      '   ',
      'express',
      'gitlab.com/inkscape/inkscape',
      'https://gitlab.com/inkscape/inkscape',
      'https://example.com/expressjs/express',
      'github.com/expressjs',
      'github.com/expressjs/express/issues',
      'github.com/expressjs/express/tree',
      'own_er/repo',
      'expressjs/express/extra',
    ]) {
      expect(readRepoInput(text), text).toBeNull()
    }
  })
})
