import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { StepFrame } from '../projects/StepFrame.tsx'
import { Funnel } from '../sales/Funnel.tsx'
import { SaleRules } from '../sales/SaleRules.tsx'
import { TimeAdjustment } from '../sales/TimeAdjustment.tsx'
import { useSaleCounts } from '../sales/useSaleCounts.ts'

export function SalesStep() {
  const { data: counts, error } = useSaleCounts()
  return (
    <StepFrame step="sales">
      <SaleRules />
      <h2>Sales used and left out</h2>
      <p>A sale is counted at the first rule that leaves it out.</p>
      {error && <ErrorAlert error={error} />}
      {counts && <Funnel {...counts} />}
      <TimeAdjustment counts={counts} />
    </StepFrame>
  )
}
