import { createBrowserRouter } from 'react-router'
import { HomePage } from './pages/HomePage'
import { NotFoundPage } from './pages/NotFoundPage'
import { RepoPage } from './pages/RepoPage'
import { Root } from './routes/Root'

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
