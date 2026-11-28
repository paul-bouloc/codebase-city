import type { RepoDescription } from '../repo/repo-request'
import type { Session } from '../session/session'

export interface Quota {
  left: number
  limit: number
  resetsAt: Date
}

/** What the Build panel shows: the button, or why not and what to do instead. */
export type PanelState =
  | { kind: 'ready'; quota: Quota }
  | { kind: 'signed-out' }
  | { kind: 'maintenance'; until: Date | null }
  | { kind: 'site-limit' }
  | { kind: 'blocked' }
  | { kind: 'quota-exhausted'; quota: Quota }
  // Refused at launch, never known before the click.
  | { kind: 'expired' }
  | { kind: 'own-build'; repo: string; stage: string | null }
  | { kind: 'being-built'; startedAt: Date }
  | { kind: 'empty' }
  | { kind: 'github-down' }
  // The description failed for another reason than GitHub: the network, or the server.
  | { kind: 'load-failed' }
  | { kind: 'failed' }
  // An analysis of this repository waits or runs: its progress, until the page follows it.
  | { kind: 'in-progress'; queued: boolean }

/**
 * The panel before any click, in the order of the server's checks: a button is never offered
 * when the server would refuse it. The site's limit shows to visitors too, instead of signing in.
 */
export function panelBeforeLaunch(repo: RepoDescription, session: Session | null): PanelState {
  if (repo.analysis) {
    return { kind: 'in-progress', queued: repo.analysis.state === 'queued' }
  }
  if (repo.head === null) {
    return { kind: 'empty' }
  }
  const { maintenance, siteLimitReached } = repo.launch
  if (maintenance) {
    return { kind: 'maintenance', until: maintenance.until }
  }
  if (!session) {
    return siteLimitReached ? { kind: 'site-limit' } : { kind: 'signed-out' }
  }
  if (session.blocked) {
    return { kind: 'blocked' }
  }
  if (siteLimitReached) {
    return { kind: 'site-limit' }
  }
  if (session.quota.left <= 0) {
    return { kind: 'quota-exhausted', quota: session.quota }
  }
  return { kind: 'ready', quota: session.quota }
}
