import { quotaTone } from '../../ui/account/quota'

/** Who is signed in, from `GET /api/me`. */
export interface Session {
  login: string
  avatarUrl: string | null
  memberSince: Date
  blocked: boolean
  quota: { left: number; limit: number; resetsAt: Date }
}

export class SessionResponseError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Checks the body of a 200 from `GET /api/me`. */
export function readSession(body: unknown): Session {
  const quota = isRecord(body) ? body.quota : null
  if (
    !isRecord(body) ||
    typeof body.login !== 'string' ||
    !(body.avatarUrl === null || typeof body.avatarUrl === 'string') ||
    typeof body.memberSince !== 'string' ||
    typeof body.blocked !== 'boolean' ||
    !isRecord(quota) ||
    typeof quota.left !== 'number' ||
    typeof quota.limit !== 'number' ||
    typeof quota.resetsAt !== 'string'
  ) {
    throw new SessionResponseError('Unexpected answer from /api/me')
  }
  const resetsAt = new Date(quota.resetsAt)
  const memberSince = new Date(body.memberSince)
  if (Number.isNaN(resetsAt.getTime()) || Number.isNaN(memberSince.getTime())) {
    throw new SessionResponseError('Unexpected date from /api/me')
  }
  return {
    login: body.login,
    avatarUrl: body.avatarUrl,
    memberSince,
    blocked: body.blocked,
    quota: { left: quota.left, limit: quota.limit, resetsAt },
  }
}

/** The site header's look: signed out, or signed in with what is left today. */
export type HeaderState = 'out' | 'in' | 'in-low' | 'in-empty' | 'in-blocked'

export function headerState(session: Session | null): HeaderState {
  if (!session) {
    return 'out'
  }
  if (session.blocked) {
    return 'in-blocked'
  }
  const tone = quotaTone(session.quota.left)
  return tone === 'exhausted' ? 'in-empty' : tone === 'low' ? 'in-low' : 'in'
}

const TEXT = {
  quota: (left: number, limit: number, time: string) =>
    `${left} of ${limit} analyses left today · resets at ${time}`,
}

/** "1:00 AM": the reset, midnight UTC, in the browser's time zone. */
export function resetTime(resetsAt: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone }).format(
    resetsAt,
  )
}

/** The account menu's quota line; none for a blocked account. */
export function quotaLine(session: Session, timeZone?: string): string | undefined {
  if (session.blocked) {
    return undefined
  }
  const { left, limit, resetsAt } = session.quota
  return TEXT.quota(left, limit, resetTime(resetsAt, timeZone))
}
