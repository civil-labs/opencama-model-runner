import { z } from 'zod'

// Zod tries `eval` to see if it can compile its checks. The content security policy
// refuses, and browsers report that as a violation even though Zod copes.
z.config({ jitless: true })
