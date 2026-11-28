import { createBrowserRouter } from 'react-router'
import { HomePage } from './pages/HomePage'
import { NotFoundPage } from './pages/NotFoundPage'
import { RepoPage } from './pages/RepoPage'
import { Root } from './routes/Root'
import { RouteError } from './routes/RouteError'

export function createRouter() {
  return createBrowserRouter([
    {
      element: <Root />,
      errorElement: <RouteError />,
      children: [
        { index: true, element: <HomePage /> },
        { path: ':owner/:repo', element: <RepoPage /> },
        { path: '*', element: <NotFoundPage /> },
      ],
    },
  ])
}
