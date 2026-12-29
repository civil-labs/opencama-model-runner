import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

afterEach(cleanup)

// jsdom doesn't have it, and TanStack Router calls it on every navigation.
window.scrollTo = () => {}
