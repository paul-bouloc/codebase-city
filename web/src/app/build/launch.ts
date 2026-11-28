import type { PanelState } from './panel-state'

/** What came of a click on Build the city. */
export type LaunchOutcome =
  // In the queue, or already taken by a worker: the page follows the analysis.
  | { kind: 'queued' }
  // Built meanwhile: the page opens the city.
  | { kind: 'ready' }
  | { kind: 'not-found' }
  | { kind: 'refused'; panel: PanelState }

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function date(value: unknown): Date | null {
  if (typeof value !== 'string') {
    return null
  }
  const read = new Date(value)
  return Number.isNaN(read.getTime()) ? null : read
}

/**
 * Reads the server's answer to `POST /api/analyses`. `limit` is the account's daily quota, for a
 * refusal that says it is used up. Anything unexpected reads as a failure, which offers to retry.
 */
export function readLaunch(status: number, body: unknown, limit: number): LaunchOutcome {
  const fields = isRecord(body) ? body : {}
  const code = typeof fields.code === 'string' ? fields.code : null
  const refused = (panel: PanelState): LaunchOutcome => ({ kind: 'refused', panel })
  if (status === 202) {
    return { kind: 'queued' }
  }
  if (status === 200 && fields.state === 'ready') {
    return { kind: 'ready' }
  }
  switch (code) {
    case 'maintenance':
      return refused({ kind: 'maintenance', until: date(fields.until) })
    case 'signed_out':
      return refused({ kind: 'expired' })
    case 'blocked':
      return refused({ kind: 'blocked' })
    case 'not_found':
      return { kind: 'not-found' }
    case 'empty':
      return refused({ kind: 'empty' })
    case 'github_unavailable':
      return refused({ kind: 'github-down' })
    case 'being_built': {
      const startedAt = date(fields.startedAt)
      return refused(startedAt ? { kind: 'being-built', startedAt } : { kind: 'failed' })
    }
    case 'already_building':
      return typeof fields.repo === 'string'
        ? refused({
            kind: 'own-build',
            repo: fields.repo,
            stage: typeof fields.stage === 'string' ? fields.stage : null,
          })
        : refused({ kind: 'failed' })
    case 'site_limit_reached':
      return refused({ kind: 'site-limit' })
    case 'quota_exhausted': {
      const resetsAt = date(fields.resetsAt)
      return refused(
        resetsAt
          ? { kind: 'quota-exhausted', quota: { left: 0, limit, resetsAt } }
          : { kind: 'failed' },
      )
    }
    default:
      return refused({ kind: 'failed' })
  }
}

/** Asks the server to build `repo` (as GitHub spells it); the network gone reads as a failure. */
export async function launchAnalysis(
  repo: string,
  limit: number,
  fetchFn: Fetch = fetch,
): Promise<LaunchOutcome> {
  let response: Response
  try {
    response = await fetchFn('/api/analyses', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo }),
    })
  } catch {
    return { kind: 'refused', panel: { kind: 'failed' } }
  }
  const body: unknown = await response.json().catch(() => null)
  return readLaunch(response.status, body, limit)
}
