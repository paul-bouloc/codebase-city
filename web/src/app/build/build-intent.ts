/**
 * A build asked for just before signing in again, so that it starts on the way back without a
 * second click. Kept in the tab's session storage, never in the address: a shared link must not
 * spend somebody's analysis behind their back.
 */

const KEY = 'codebase-city:build-intent'
// Longer than any sign-in, short enough not to surprise someone who comes back later.
export const INTENT_MS = 10 * 60_000

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>

function storage(): Storage | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

/** Remembers that `repo` is to be built once signed in. */
export function keepBuildIntent(repo: string, now = Date.now(), store = storage()): void {
  try {
    store?.setItem(KEY, JSON.stringify({ repo: repo.toLowerCase(), at: now }))
  } catch {
    // Storage full or refused: the user clicks once more after signing in.
  }
}

/**
 * Whether a build of `repo` was asked for in the last ten minutes. Read once: the intent is gone
 * afterwards, whatever the answer.
 */
export function takeBuildIntent(repo: string, now = Date.now(), store = storage()): boolean {
  let kept: string | null = null
  try {
    kept = store?.getItem(KEY) ?? null
    store?.removeItem(KEY)
  } catch {
    return false
  }
  if (!kept) {
    return false
  }
  try {
    const intent: unknown = JSON.parse(kept)
    if (typeof intent !== 'object' || intent === null) {
      return false
    }
    const { repo: keptRepo, at } = intent as Record<string, unknown>
    return (
      keptRepo === repo.toLowerCase() &&
      typeof at === 'number' &&
      now >= at &&
      now - at <= INTENT_MS
    )
  } catch {
    return false
  }
}
