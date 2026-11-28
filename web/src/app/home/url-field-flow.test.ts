import { describe, expect, it } from 'vitest'
import type { RepoDescription } from '../repo/repo-request'
import { fieldState, pausedStatus, submitOutcome } from './url-field-flow'

const fastapi = { owner: 'fastapi', repo: 'fastapi' }

function described(repo: string, defaultBranch: string) {
  return { kind: 'repo', repo: { repo, defaultBranch } as RepoDescription } as const
}

describe('pausedStatus', () => {
  it('checks the format only', () => {
    expect(pausedStatus('')).toEqual({ kind: 'help' })
    expect(pausedStatus('  ')).toEqual({ kind: 'help' })
    expect(pausedStatus('github.com/fastapi/fastapi')).toEqual({ kind: 'help' })
    expect(pausedStatus('gitlab.com/inkscape/inkscape')).toEqual({ kind: 'invalid' })
  })
})

describe('submitOutcome', () => {
  it('opens the repository as GitHub spells it', () => {
    expect(
      submitOutcome(
        { name: { owner: 'FastAPI', repo: 'FastAPI' }, branch: null },
        described('fastapi/fastapi', 'master'),
      ),
    ).toEqual({ kind: 'open', path: '/fastapi/fastapi', branchNote: null })
  })

  it('notes the default branch when another was pasted', () => {
    expect(
      submitOutcome(
        { name: fastapi, branch: '0.115-fixes' },
        described('fastapi/fastapi', 'master'),
      ),
    ).toEqual({
      kind: 'open',
      path: '/fastapi/fastapi',
      branchNote: { shown: 'master', pasted: '0.115-fixes' },
    })
    expect(
      submitOutcome({ name: fastapi, branch: 'master' }, described('fastapi/fastapi', 'master')),
    ).toMatchObject({ branchNote: null })
  })

  it('knows a default branch with slashes, and a file on it', () => {
    const release = described('fastapi/fastapi', 'release/v2')
    for (const branch of ['release/v2', 'release/v2/docs/index.md']) {
      expect(submitOutcome({ name: fastapi, branch }, release), branch).toMatchObject({
        branchNote: null,
      })
    }
    for (const branch of ['release', 'release/v3', 'release/v2-old']) {
      expect(submitOutcome({ name: fastapi, branch }, release), branch).toMatchObject({
        branchNote: { shown: 'release/v2', pasted: branch === 'release' ? 'release' : null },
      })
    }
  })

  it('stays on a repository GitHub does not know', () => {
    expect(submitOutcome({ name: fastapi, branch: null }, { kind: 'not-found' })).toEqual({
      kind: 'not-found',
      repo: 'fastapi/fastapi',
    })
  })

  it('opens the typed name when the server could not answer', () => {
    expect(submitOutcome({ name: fastapi, branch: 'dev' }, 'failed')).toEqual({
      kind: 'open',
      path: '/fastapi/fastapi',
      branchNote: null,
    })
  })
})

describe('fieldState', () => {
  it('shows a check as a submit', () => {
    expect(fieldState({ kind: 'checking', repo: 'a/b' })).toBe('submitting')
    expect(fieldState({ kind: 'help' })).toBe('empty')
  })
})
