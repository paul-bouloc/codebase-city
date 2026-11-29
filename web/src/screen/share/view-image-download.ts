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

/** Saves a file through the browser's own download. */
export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  // The download has its own hold on the file: the address is no longer needed.
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
