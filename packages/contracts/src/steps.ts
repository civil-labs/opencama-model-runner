/** The steps of a project, in order. */
export const steps = [
  'data',
  'groups',
  'sales',
  'evaluate',
  'variables',
  'models',
  'results',
] as const
export type Step = (typeof steps)[number]

/** Changing a step clears its own acceptance, and that of every step after it. */
export function acceptedAfterChange(accepted: readonly Step[], changed: Step): Step[] {
  return accepted.filter((step) => steps.indexOf(step) < steps.indexOf(changed))
}

export const jobKinds = ['import_dataset', 'check_sales', 'run_models'] as const
export type JobKind = (typeof jobKinds)[number]

export const jobStates = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const
export type JobState = (typeof jobStates)[number]
