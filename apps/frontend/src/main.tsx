// First, because Zod reads it as soon as anything makes a schema.
import './zod.ts'
import './stylex.css'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createApi } from './api.ts'
import { createAppRouter } from './router.tsx'

const api = createApi()
const router = createAppRouter(api)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={api.queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
)
