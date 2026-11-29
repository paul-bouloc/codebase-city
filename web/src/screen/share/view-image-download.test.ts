import { describe, expect, it } from 'vitest'
import { cssDuration, imageFileName, oneAtATime } from './view-image-download'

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
