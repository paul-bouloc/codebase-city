import { createBrowserRouter, Outlet, ScrollRestoration } from 'react-router'
import { HomePage } from './pages/HomePage'
import { NotFoundPage } from './pages/NotFoundPage'
import { RepoPage } from './pages/RepoPage'
import { useLocalLinks } from './routes/use-local-links'
import { useSignInOutcome } from './session/use-sign-in-outcome'

function Root() {
  useLocalLinks()
  useSignInOutcome()
  return (
    <>
      <ScrollRestoration />
      <Outlet />
    </>
  )
}

export function createRouter() {
  return createBrowserRouter([
    {
      element: <Root />,
      children: [
        { index: true, element: <HomePage /> },
        { path: ':owner/:repo', element: <RepoPage /> },
        { path: '*', element: <NotFoundPage /> },
      ],
    },
  ])
}
