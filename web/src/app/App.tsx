import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import { RouterProvider } from 'react-router/dom'
import { ToastProvider } from '../ui/feedback/ToastProvider'
import { createRouter } from './router'

export function App() {
  const [client] = useState(() => new QueryClient())
  const [router] = useState(createRouter)
  return (
    <QueryClientProvider client={client}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>
  )
}
