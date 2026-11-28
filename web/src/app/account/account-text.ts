/** "March 4, 2026": the day someone first signed in, in the browser's time zone. */
export function memberSinceDate(memberSince: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone,
  }).format(memberSince)
}

/** Where the deletion stands: `asking` until the button is pressed, then the server's answer. */
export type DeletePhase = 'asking' | 'deleting' | 'failed' | 'done'

/**
 * Signed out on `/account`, the page goes home. Never off to GitHub on its own: GitHub signs back
 * in, without a word, anyone who once allowed the app, so a sign-out, the Back button after a
 * deletion or a reload would open a session, or a new account. While the deletion runs or once it
 * is done, the page stays: a session read that answers 401 meanwhile is the deletion itself.
 */
export function leavesForHome(signedOut: boolean, phase: DeletePhase): boolean {
  return signedOut && (phase === 'asking' || phase === 'failed')
}
