import { createBrowserRouter } from 'react-router'
import { AccountPage } from './account/AccountPage'
import { HomePage } from './pages/HomePage'
import { NotFoundPage } from './pages/NotFoundPage'
import { RepoPage } from './pages/RepoPage'
import { PrivacyPage } from './privacy/PrivacyPage'
import { Root } from './routes/Root'
import { RouteError } from './routes/RouteError'

export function createRouter() {
  return createBrowserRouter([
    {
      element: <Root />,
      errorElement: <RouteError />,
      children: [
        { index: true, element: <HomePage /> },
        { path: 'privacy', element: <PrivacyPage /> },
        { path: 'account', element: <AccountPage /> },
        // Apart from the public site's code: loaded only when asked for.
        {
          path: 'admin/*',
          lazy: async () => ({ Component: (await import('./admin/AdminRoutes')).AdminRoutes }),
        },
        { path: ':owner/:repo', element: <RepoPage /> },
        { path: ':owner/:repo/at/:sha', element: <RepoPage /> },
        { path: '*', element: <NotFoundPage /> },
      ],
    },
  ])
}
