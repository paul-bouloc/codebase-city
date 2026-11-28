import { onlineManager, QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RepoAnswer, RepoDescription } from '../repo/repo-request'
import { BRANCH_NOTE_MS, PAUSE_MS, UrlFieldController } from './url-field-controller'
import type { FieldStatus } from './url-field-flow'

function described(repo: string, defaultBranch = 'main'): RepoAnswer {
  return { kind: 'repo', repo: { repo, defaultBranch } as RepoDescription }
}

function field(answer: () => Promise<RepoAnswer>) {
  const shown: FieldStatus[] = []
  const went: string[] = []
  const notes: unknown[] = []
  const focused: boolean[] = []
  const controller = new UrlFieldController({
    queryClient: new QueryClient(),
    show: (status) => shown.push(status),
    navigate: (path, note) => {
      went.push(path)
      notes.push(note)
    },
    focus: (select) => focused.push(select),
    describe: answer,
  })
  const detach = controller.attach()
  return { controller, detach, shown, went, notes, focused, last: () => shown.at(-1)?.kind }
}

describe('UrlFieldController', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('checks the format only once typing pauses', () => {
    const f = field(async () => ({ kind: 'not-found' }))
    f.controller.change('gitlab.com/a')
    f.controller.change('gitlab.com/a/b')
    expect(f.last()).toBe('typing')
    vi.advanceTimersByTime(PAUSE_MS - 1)
    expect(f.last()).toBe('typing')
    vi.advanceTimersByTime(1)
    expect(f.last()).toBe('invalid')
    expect(f.shown.filter((s) => s.kind === 'invalid')).toHaveLength(1)
  })

  it('refuses an empty submit and focuses the field', async () => {
    const f = field(async () => ({ kind: 'not-found' }))
    await f.controller.submit('  ')
    expect(f.last()).toBe('invalid')
    expect(f.focused).toEqual([false])
  })

  it('stays on a repository GitHub does not know, its text selected', async () => {
    const f = field(async () => ({ kind: 'not-found' }))
    await f.controller.submit('expressjs/expresss')
    expect(f.shown.map((s) => s.kind)).toEqual(['checking', 'not-found'])
    expect(f.focused).toEqual([true])
    expect(f.went).toEqual([])
  })

  it('opens the repository as GitHub spells it', async () => {
    const f = field(async () => described('fastify/fastify'))
    await f.controller.submit('github.com/Fastify/Fastify.git')
    expect(f.went).toEqual(['/fastify/fastify'])
  })

  it('shows the branch note for a second before leaving', async () => {
    const f = field(async () => described('fastapi/fastapi', 'master'))
    await f.controller.submit('github.com/fastapi/fastapi/tree/0.115-fixes')
    expect(f.last()).toBe('branch')
    vi.advanceTimersByTime(BRANCH_NOTE_MS - 1)
    expect(f.went).toEqual([])
    vi.advanceTimersByTime(1)
    expect(f.went).toEqual(['/fastapi/fastapi'])
    // The repository's page repeats it.
    expect(f.notes).toEqual([{ shown: 'master', pasted: '0.115-fixes' }])
  })

  it('opens the typed repository when the server fails', async () => {
    const f = field(async () => {
      throw new Error('503')
    })
    await f.controller.submit('expressjs/express')
    expect(f.went).toEqual(['/expressjs/express'])
  })

  it('opens the typed repository at once when the browser is offline', async () => {
    onlineManager.setOnline(false)
    try {
      const f = field(async () => {
        throw new TypeError('Failed to fetch')
      })
      await f.controller.submit('expressjs/express')
      expect(f.went).toEqual(['/expressjs/express'])
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('does nothing once the field is gone', async () => {
    let answer: (value: RepoAnswer) => void = () => {}
    const f = field(() => new Promise((resolve) => (answer = resolve)))
    const submitted = f.controller.submit('expressjs/express')
    f.detach()
    answer(described('expressjs/express'))
    await submitted
    expect(f.went).toEqual([])
    f.controller.change('a/b')
    f.detach()
    vi.advanceTimersByTime(PAUSE_MS)
    expect(f.last()).toBe('typing')
  })
})
