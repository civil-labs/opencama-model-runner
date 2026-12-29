import { steps, type Step } from '@model-runner/contracts'

/** What each step is called, and what it's for. */
export const STEPS: Record<Step, { name: string; about: string }> = {
  data: {
    name: 'Data',
    about: 'Choose a civil-os dataset, and see what is in it and what is missing.',
  },
  groups: {
    name: 'Model groups',
    about: 'Sort parcels into groups that are valued separately, such as houses and shops.',
  },
  sales: { name: 'Sales', about: 'Decide which sales are fair examples of market value.' },
  evaluate: {
    name: 'Evaluate',
    about: 'See how close the existing values are to the sales. You can skip this step.',
  },
  variables: { name: 'Variables', about: 'Choose the characteristics that the models learn from.' },
  models: { name: 'Models', about: 'Choose the models, and run them.' },
  results: { name: 'Results', about: 'See how the models did, and the value of every parcel.' },
}

export const isStep = (value: string): value is Step =>
  (steps as readonly string[]).includes(value)
