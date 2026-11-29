// Sample data for the admin components page: invented accounts, nothing read from a server.
import type { AdminNavItem } from '../../src/ui/admin/AdminNav'
import type { UserStatus } from '../../src/ui/display/Badge'

export const NAV_ITEMS: AdminNavItem[] = [
  { key: 'dashboard', href: '#dashboard', label: 'Dashboard', icon: 'dashboard' },
  { key: 'users', href: '#users', label: 'Users', icon: 'users', count: '1,284' },
  { key: 'analyses', href: '#analyses', label: 'Analyses', icon: 'analyses', count: '2 building' },
  { key: 'cities', href: '#cities', label: 'Cities', icon: 'cities', count: '2,410' },
  { key: 'settings', href: '#settings', label: 'Settings', icon: 'settings' },
  { key: 'audit', href: '#audit', label: 'Audit log', icon: 'audit' },
]

export const ACCOUNT = { login: 'theo-marchand', role: 'Owner' }

export interface SampleUser {
  login: string
  status: UserStatus
  analysesToday: number
  // Null: the site's default quota.
  quota: number | null
  joined: string
}

const LOGINS = [
  'theo-marchand',
  'ada-lovelace',
  'grace-hopper',
  'linus-t',
  'margaret-h',
  'dennis-ritchie',
  'barbara-liskov',
  'ken-thompson',
  'frances-allen',
  'edsger-d',
  'radia-perlman',
  'john-mccarthy',
  'katherine-j',
  'alan-kay',
  'hedy-lamarr',
  'donald-knuth',
  'shafi-g',
  'tim-bl',
  'annie-easley',
  'guido-vr',
  'a-very-long-login-that-does-not-fit-in-its-column',
  'yukihiro-m',
  'joan-clarke',
]

// Deterministic: the same page on every load.
export const USERS: SampleUser[] = LOGINS.map((login, index) => ({
  login,
  status: index % 7 === 3 ? 'blocked' : 'active',
  analysesToday: (index * 7) % 11,
  quota: index % 5 === 0 ? 25 : null,
  joined: `2026-${String((index % 11) + 1).padStart(2, '0')}-${String((index % 27) + 1).padStart(2, '0')}`,
}))
