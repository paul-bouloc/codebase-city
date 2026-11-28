/** "March 4, 2026": the day someone first signed in, in the browser's time zone. */
export function memberSinceDate(memberSince: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone,
  }).format(memberSince)
}

/** The account page signed out: back from a sign-in that failed, or off to sign in. */
export type SignedOutMove = 'wait' | 'home' | 'sign-in'

/**
 * Signed out on `/account`, the page sends to GitHub to sign in. Back from a sign-in that was
 * cancelled or failed, it goes home instead, once the address has been cleaned and the outcome
 * told, rather than send to GitHub again and again.
 */
export function signedOutMove(
  cameBackFromSignIn: boolean,
  outcomeInAddress: boolean,
): SignedOutMove {
  if (!cameBackFromSignIn) {
    return 'sign-in'
  }
  return outcomeInAddress ? 'wait' : 'home'
}
