import type { Step } from '@model-runner/contracts'
import { STEPS } from '../steps.ts'

export function StepPage({ step }: { step: Step }) {
  const { name, about } = STEPS[step]
  return (
    <>
      <h1>{name}</h1>
      <p>{about}</p>
      <p>This step isn&apos;t ready yet.</p>
    </>
  )
}
