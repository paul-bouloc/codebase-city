import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Photo } from './photo'
import { type EventSourceLike, ProgressStream, retryDelay } from './progress-stream'

class FakeSource implements EventSourceLike {
  listeners = new Map<string, (event: MessageEvent) => void>()
  onerror: ((event: Event) => void) | null = null
  closed = false

  addEventListener(type: string, listener: (event: MessageEvent) => void): void {
    this.listeners.set(type, listener)
  }

  close(): void {
    this.closed = true
  }

  send(type: string, data: unknown): void {
    this.listeners.get(type)?.({ data: JSON.stringify(data) } as MessageEvent)
  }

  fail(): void {
    this.onerror?.(new Event('error'))
  }
}

const photo = {
  repo: 'a/b',
  state: 'building',
  stage: 'downloading',
  failure: null,
  limit: null,
  position: null,
  queuedAt: '2026-11-28T10:00:00Z',
  startedAt: '2026-11-28T10:00:01Z',
  finishedAt: null,
  live: null,
}

describe('ProgressStream', () => {
  let sources: FakeSource[]
  let photos: Photo[]
  let reconnecting: boolean[]
  let ended: number
  let gone: number
  let exists: boolean
  let stream: ProgressStream

  beforeEach(() => {
    vi.useFakeTimers()
    sources = []
    photos = []
    reconnecting = []
    ended = 0
    gone = 0
    exists = true
    stream = new ProgressStream(
      '/api/analyses/3/events',
      {
        onPhoto: (read) => photos.push(read),
        onReconnecting: (lost) => reconnecting.push(lost),
        onEnd: () => {
          ended += 1
        },
        onGone: () => {
          gone += 1
        },
      },
      async () => exists,
      () => {
        const source = new FakeSource()
        sources.push(source)
        return source
      },
    )
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('passes each photo on, and stops at the end', () => {
    stream.attach()
    sources[0]?.send('progress', photo)
    sources[0]?.send('progress', { ...photo, state: 'done' })
    sources[0]?.send('end', {})
    expect(photos.map((read) => read.state)).toEqual(['building', 'done'])
    expect(ended).toBe(1)
    expect(sources[0]?.closed).toBe(true)
    // The browser would open it again by itself: it is closed, and nothing else opens.
    sources[0]?.fail()
    vi.advanceTimersByTime(60_000)
    expect(sources).toHaveLength(1)
    expect(reconnecting).toEqual([])
  })

  it('opens again at 1, 2, 4, 8 then every 15 s, and says so once', async () => {
    stream.attach()
    const delays = [1_000, 2_000, 4_000, 8_000, 15_000, 15_000]
    for (const [index, delay] of delays.entries()) {
      sources[index]?.fail()
      expect(sources[index]?.closed).toBe(true)
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(sources).toHaveLength(index + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(sources).toHaveLength(index + 2)
    }
    expect(reconnecting).toEqual([true])
    sources.at(-1)?.send('progress', photo)
    expect(reconnecting).toEqual([true, false])
    // Back to the first delay.
    sources.at(-1)?.fail()
    const count = sources.length
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sources).toHaveLength(count + 1)
  })

  it('stops for good once the analysis no longer exists', async () => {
    stream.attach()
    sources[0]?.fail()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sources).toHaveLength(2)
    exists = false
    sources[1]?.fail()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sources).toHaveLength(2)
    expect(gone).toBe(1)
  })

  it('ignores a photo it cannot read', () => {
    stream.attach()
    sources[0]?.send('progress', { state: 'lost' })
    expect(photos).toEqual([])
  })

  it('closes everything when detached', async () => {
    const detach = stream.attach()
    sources[0]?.fail()
    detach()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sources).toHaveLength(1)
    // Attached again, as strict mode does.
    const again = stream.attach()
    expect(sources).toHaveLength(2)
    again()
    expect(sources[1]?.closed).toBe(true)
  })

  it('waits longer after the fourth try', () => {
    expect([0, 1, 2, 3, 4, 9].map(retryDelay)).toEqual([1_000, 2_000, 4_000, 8_000, 15_000, 15_000])
  })
})
