import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cssDuration,
  downloadBlob,
  imageFileName,
  makeViewImage,
  oneAtATime,
  type ViewImageSteps,
} from './view-image-download'

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'

describe('imageFileName', () => {
  it('names the picture after the repository and the short commit', () => {
    expect(imageFileName('microsoft', 'vscode', SHA)).toBe('microsoft-vscode-a1b2c3d.png')
  })

  it('keeps what GitHub names may hold, and nothing a file name should not', () => {
    expect(imageFileName('my-org', 'site.github_io', SHA)).toBe('my-org-site.github_io-a1b2c3d.png')
    expect(imageFileName('a/b', 'c d\\e', SHA)).toBe('a-b-c-d-e-a1b2c3d.png')
  })
})

describe('oneAtATime', () => {
  it('does nothing while the task runs, and runs it again once it has ended', async () => {
    let calls = 0
    let finish = () => {}
    const run = oneAtATime(() => {
      calls += 1
      return new Promise<void>((resolve) => {
        finish = resolve
      })
    })
    const first = run()
    expect(first).not.toBeNull()
    expect(run()).toBeNull()
    expect(calls).toBe(1)
    finish()
    await first
    const second = run()
    expect(second).not.toBeNull()
    expect(calls).toBe(2)
    finish()
    await second
  })

  it('runs again after a task that failed, at once or later', async () => {
    const thrown = oneAtATime((): Promise<void> => {
      throw new Error('no context')
    })
    await expect(thrown()).rejects.toThrow('no context')
    await expect(thrown()).rejects.toThrow('no context')
    const rejected = oneAtATime(() => Promise.reject(new Error('no blob')))
    await expect(rejected()).rejects.toThrow('no blob')
    await expect(rejected()).rejects.toThrow('no blob')
  })
})

describe('cssDuration', () => {
  it('reads milliseconds and seconds, and nothing else', () => {
    expect(cssDuration('200ms')).toBe(200)
    expect(cssDuration(' 0.12s ')).toBe(120)
    expect(cssDuration('.5s')).toBe(500)
    expect(cssDuration('')).toBe(0)
    expect(cssDuration('var(--duration-fast)')).toBe(0)
  })
})

describe('makeViewImage', () => {
  const IMAGE = new Blob(['png'])

  /** The steps, each noting itself in `log` when it runs. */
  function steps(log: string[], overrides: Partial<ViewImageSteps> = {}): ViewImageSteps {
    return {
      busy: (busy) => log.push(busy ? 'busy' : 'idle'),
      shown: async () => {
        log.push('shown')
      },
      capture: async () => {
        log.push('capture')
        return IMAGE
      },
      save: (image) => log.push(image === IMAGE ? 'save' : 'save another'),
      done: () => log.push('done'),
      failed: () => log.push('failed'),
      ...overrides,
    }
  }

  it('shows the button busy, waits for it to be seen, draws, saves, then says it is done', async () => {
    const log: string[] = []
    await makeViewImage(steps(log))
    expect(log).toEqual(['busy', 'shown', 'capture', 'save', 'idle', 'done'])
  })

  it('says it failed, and frees the button, when the picture cannot be drawn', async () => {
    const log: string[] = []
    await makeViewImage(
      steps(log, {
        capture: () => Promise.reject(new Error('context lost')),
      }),
    )
    expect(log).toEqual(['busy', 'shown', 'idle', 'failed'])
  })

  it('says it failed when the picture cannot be saved, or the wait breaks', async () => {
    const saving: string[] = []
    await makeViewImage(
      steps(saving, {
        save: () => {
          throw new Error('no anchor')
        },
      }),
    )
    expect(saving).toEqual(['busy', 'shown', 'capture', 'idle', 'failed'])
    const waiting: string[] = []
    await makeViewImage(steps(waiting, { shown: () => Promise.reject(new Error('gone')) }))
    expect(waiting).toEqual(['busy', 'idle', 'failed'])
  })
})

describe('downloadBlob', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('clicks a link named after the file, and lets go of its address only later', () => {
    vi.useFakeTimers()
    const link = { href: '', download: '', click: vi.fn() }
    const revoked: string[] = []
    vi.stubGlobal('document', { createElement: () => link })
    vi.stubGlobal('URL', {
      createObjectURL: () => 'blob:picture',
      revokeObjectURL: (url: string) => revoked.push(url),
    })
    downloadBlob(new Blob(['png']), 'acme-harbor-a1b2c3d.png')
    expect(link.click).toHaveBeenCalledOnce()
    expect(link.href).toBe('blob:picture')
    expect(link.download).toBe('acme-harbor-a1b2c3d.png')
    vi.advanceTimersByTime(1000)
    expect(revoked).toEqual([])
    vi.advanceTimersByTime(30_000)
    expect(revoked).toEqual(['blob:picture'])
  })
})
