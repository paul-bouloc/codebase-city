import { type Photo, readPhoto } from './photo'

/** What the stream needs of an `EventSource`. */
export interface EventSourceLike {
  addEventListener(type: string, listener: (event: MessageEvent) => void): void
  onerror: ((event: Event) => void) | null
  close(): void
}

export interface ProgressListener {
  onPhoto: (photo: Photo) => void
  // The live updates are lost, or back.
  onReconnecting: (reconnecting: boolean) => void
  // The analysis is over: its last photo came before.
  onEnd: () => void
  // The analysis no longer exists: removed with its repository.
  onGone: () => void
}

// Whether the analysis still exists, asked when the stream is lost: a stream the server refuses
// (404) or closes on a removed analysis looks like any network error to an `EventSource`.
export type Exists = () => Promise<boolean>

interface Timers {
  setTimeout: (run: () => void, ms: number) => unknown
  clearTimeout: (timer: unknown) => void
}

// Tries again after 1, 2, 4 and 8 s, then every 15 s (spec 03).
const RETRY_MS = [1_000, 2_000, 4_000, 8_000]
const RETRY_LAST_MS = 15_000

export function retryDelay(attempt: number): number {
  return RETRY_MS[attempt] ?? RETRY_LAST_MS
}

/**
 * Follows `GET /api/analyses/{id}/events`. The browser's own reconnection keeps its pace: the
 * stream closes on an error and opens again at ours. Each photo is the whole state, so coming
 * back has nothing to catch up. Nothing happens until `attach()`, which returns its undoing.
 */
export class ProgressStream {
  private source: EventSourceLike | null = null
  private timer: unknown = null
  private attempt = 0
  private lost = false
  private ended = false
  // Bumped by `stop()`: an answer about an older stream is ignored.
  private generation = 0

  constructor(
    private readonly url: string,
    private readonly listener: ProgressListener,
    private readonly exists: Exists,
    private readonly open: (url: string) => EventSourceLike = (url) => new EventSource(url),
    private readonly timers: Timers = {
      setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
      clearTimeout: (timer) => globalThis.clearTimeout(timer as ReturnType<typeof setTimeout>),
    },
  ) {}

  attach(): () => void {
    this.ended = false
    this.connect()
    return () => this.stop()
  }

  private connect(): void {
    this.timer = null
    const source = this.open(this.url)
    this.source = source
    source.addEventListener('progress', (event) => {
      let photo: Photo
      try {
        photo = readPhoto(JSON.parse(event.data))
      } catch {
        // A photo this version cannot read: the next one may.
        return
      }
      this.attempt = 0
      if (this.lost) {
        this.lost = false
        this.listener.onReconnecting(false)
      }
      this.listener.onPhoto(photo)
    })
    source.addEventListener('end', () => {
      this.ended = true
      this.stop()
      this.listener.onEnd()
    })
    source.onerror = () => {
      if (this.ended || this.source !== source) {
        return
      }
      source.close()
      this.source = null
      if (!this.lost) {
        this.lost = true
        this.listener.onReconnecting(true)
      }
      const generation = this.generation
      const delay = retryDelay(this.attempt)
      this.attempt += 1
      void this.exists()
        // Unknown: the network or the server is down, it is tried again.
        .catch(() => true)
        .then((exists) => {
          if (generation !== this.generation) {
            return
          }
          if (!exists) {
            this.ended = true
            this.listener.onGone()
            return
          }
          this.timer = this.timers.setTimeout(() => this.connect(), delay)
        })
    }
  }

  private stop(): void {
    this.generation += 1
    this.source?.close()
    this.source = null
    if (this.timer !== null) {
      this.timers.clearTimeout(this.timer)
      this.timer = null
    }
  }
}
