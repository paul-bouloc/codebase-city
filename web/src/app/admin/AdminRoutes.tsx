import { useQuery } from '@tanstack/react-query'
import { Outlet, Route, Routes, useLocation, useNavigate } from 'react-router'
import { Button } from '../../ui/actions/Button'
import { AdminNav, type AdminNavItem } from '../../ui/admin/AdminNav'
import { ScrollArea } from '../../ui/display/ScrollArea'
import { InlineAlert } from '../../ui/feedback/InlineAlert'
import { NotFoundPage } from '../pages/NotFoundPage'
import { useSignOut } from '../session/use-session'
import styles from './AdminRoutes.module.css'
import { AnalysesPage } from './AnalysesPage'
import { AnalysisPage } from './AnalysisPage'
import { AuditPage } from './AuditPage'
import { type AdminMe, AdminNotFoundError, adminMeQuery } from './admin-api'
import { CitiesPage } from './CitiesPage'
import { DashboardPage } from './DashboardPage'
import { SettingsPage } from './SettingsPage'
import { UserPage } from './UserPage'
import { UsersPage } from './UsersPage'

const TEXT = {
  role: 'Owner',
  failedTitle: 'The admin couldn’t be loaded.',
  failedBody: 'Nothing was changed. Try again in a moment.',
  tryAgain: 'Try again',
}

// The key of each is the part of its address after `/admin/`: none for the dashboard.
function navItems(me: AdminMe): AdminNavItem[] {
  return [
    { key: '', href: '/admin', label: 'Dashboard', icon: 'dashboard' },
    {
      key: 'users',
      href: '/admin/users',
      label: 'Users',
      icon: 'users',
      count: me.users.toLocaleString('en-US'),
    },
    {
      key: 'analyses',
      href: '/admin/analyses',
      label: 'Analyses',
      icon: 'analyses',
      count: me.building > 0 ? `${me.building.toLocaleString('en-US')} building` : undefined,
    },
    {
      key: 'cities',
      href: '/admin/cities',
      label: 'Cities',
      icon: 'cities',
      count: me.cities.toLocaleString('en-US'),
    },
    { key: 'settings', href: '/admin/settings', label: 'Settings', icon: 'settings' },
    { key: 'audit', href: '/admin/audit', label: 'Audit log', icon: 'audit' },
  ]
}

/**
 * Everything under `/admin`, loaded apart from the public site. The server says who may see it:
 * anyone else gets the public 404, as for an unknown address, and nothing of the admin shows
 * before the answer.
 */
export function AdminRoutes() {
  const me = useQuery(adminMeQuery())
  if (me.isPending) {
    return <div className={styles.waiting} aria-busy="true" />
  }
  if (me.error instanceof AdminNotFoundError) {
    return <NotFoundPage />
  }
  // Once in, a failed refresh leaves the page and its last counts in place.
  if (!me.data) {
    return (
      <div className={styles.failed}>
        <InlineAlert
          tone="error"
          title={TEXT.failedTitle}
          action={
            <Button size="sm" loading={me.isFetching} onClick={() => void me.refetch()}>
              {TEXT.tryAgain}
            </Button>
          }
        >
          {TEXT.failedBody}
        </InlineAlert>
      </div>
    )
  }
  return (
    <Routes>
      <Route element={<AdminFrame me={me.data} />}>
        <Route index element={<DashboardPage />} />
        <Route path="users" element={<UsersPage />} />
        <Route path="users/:login" element={<UserPage />} />
        <Route path="analyses" element={<AnalysesOfAddress />} />
        <Route path="analyses/:id" element={<AnalysisPage />} />
        <Route path="cities" element={<CitiesPage />} />
        <Route path="audit" element={<AuditPage />} />
        <Route path="settings" element={<SettingsPage />} />
      </Route>
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  )
}

/** Another `status` in the address is another list: its filters start again from it. */
function AnalysesOfAddress() {
  const { search } = useLocation()
  return <AnalysesPage key={search} />
}

/** The rail on the left of every admin page, and the page beside it. */
function AdminFrame({ me }: { me: AdminMe }) {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const signOut = useSignOut()
  const current = pathname.split('/')[2] ?? ''
  return (
    <div className={styles.layout}>
      <ScrollArea>
        <AdminNav
          items={navItems(me)}
          current={current}
          publicHref="/"
          account={{ login: me.login, avatarSrc: me.avatarUrl ?? undefined, role: TEXT.role }}
          // Signing out forgets what the admin read.
          onSignOut={() => signOut(me.login, () => navigate('/'))}
        />
      </ScrollArea>
      <main className={styles.main}>
        <ScrollArea viewportClassName={styles.page}>
          <Outlet />
        </ScrollArea>
      </main>
    </div>
  )
}
