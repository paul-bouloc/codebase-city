import { shortSha } from './share-link'

// Downloading the picture of the view: its file's name, one picture at a time, the download.

/**
 * The picture's file name: `owner-repo-a1b2c3d.png`. GitHub names keep to letters, digits, `-`,
 * `_` and `.`; anything else would become a `-`.
 */
export function imageFileName(owner: string, repo: string, sha: string): string {
  const safe = (part: string) => part.replace(/[^A-Za-z0-9._-]/g, '-')
  return `${safe(owner)}-${safe(repo)}-${safe(shortSha(sha))}.png`
}

/**
 * A task that runs once at a time: called while it runs, it does nothing and gives null; once it
 * has ended, well or not, it runs again.
 */
export function oneAtATime<T>(task: () => Promise<T>): () => Promise<T> | null {
  let running = false
  return () => {
    if (running) {
      return null
    }
    running = true
    let run: Promise<T>
    try {
      run = task()
    } catch (error) {
      run = Promise.reject(error)
    }
    return run.finally(() => {
      running = false
    })
  }
}

/** What making the picture of the view takes from the screen. */
export interface ViewImageSteps {
  /** The button shows it is busy, or no longer. */
  busy: (busy: boolean) => void
  /** Resolves once the busy button can be seen: drawing the picture holds the page. */
  shown: () => Promise<void>
  capture: () => Promise<Blob>
  save: (image: Blob) => void
  /** The picture is saved. */
  done: () => void
  /** It could not be made or saved. */
  failed: () => void
}

/** Makes the picture of the view and saves it, the button busy meanwhile, whatever happens. */
export async function makeViewImage(steps: ViewImageSteps): Promise<void> {
  steps.busy(true)
  let saved = false
  try {
    await steps.shown()
    steps.save(await steps.capture())
    saved = true
  } catch {
    // Told below, by `failed`.
  } finally {
    steps.busy(false)
  }
  if (saved) {
    steps.done()
  } else {
    steps.failed()
  }
}

/** A CSS duration in milliseconds (`200ms`, `0.2s`); 0 for one it cannot read. */
export function cssDuration(value: string): number {
  const match = /^\s*(\d*\.?\d+)(ms|s)\s*$/.exec(value)
  if (!match) {
    return 0
  }
  const amount = Number(match[1])
  return match[2] === 's' ? amount * 1000 : amount
}

/**
 * Resolves once what was just rendered has been drawn and a fade of `ms` after it has ended. A
 * hidden tab draws no frame: it then resolves once the tab shows again.
 */
export function afterFrame(ms: number): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, ms)))
}

/** How long a downloaded file's address lives: the browser has begun saving it by then. */
const REVOKE_AFTER_MS = 30_000

/** Saves a file through the browser's own download. */
export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  // Some browsers read the address after the click returns: it is let go a while later.
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS)
}
