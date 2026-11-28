import type { CityAccount } from '../../screen/CityTopBar'
import { quotaLine, type Session } from '../session/session'
import { ACCOUNT_PATH } from '../site/site-links'

/** The account menu of a city's top bar: the same entries as the site's header. */
export function cityAccount(
  session: Session,
  signOut: (login: string) => void,
  timeZone?: string,
): CityAccount {
  return {
    login: session.login,
    avatarSrc: session.avatarUrl ?? undefined,
    quota: quotaLine(session, timeZone),
    accountHref: ACCOUNT_PATH,
    onSignOut: () => signOut(session.login),
  }
}
