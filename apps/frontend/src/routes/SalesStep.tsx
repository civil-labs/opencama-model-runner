import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { SplitPage } from '../projects/SplitPage.tsx'
import { StepFrame } from '../projects/StepFrame.tsx'
import { CheckSales } from '../sales/CheckSales.tsx'
import { Funnel } from '../sales/Funnel.tsx'
import { SaleRules } from '../sales/SaleRules.tsx'
import { SalesReview } from '../sales/SalesReview.tsx'
import { TimeAdjustment } from '../sales/TimeAdjustment.tsx'
import { useSaleCounts } from '../sales/useSaleCounts.ts'
import { useSalesCheck } from '../sales/useSalesCheck.ts'

export function SalesStep() {
  const { data: counts, error } = useSaleCounts()
  const { data: check } = useSalesCheck()
  return (
    <SplitPage beside={<SalesReview />}>
      <StepFrame step="sales">
        <SaleRules />
        <CheckSales />
        <h2>Sales used and left out</h2>
        <p>A sale is counted at the first rule that leaves it out.</p>
        {error && <ErrorAlert error={error} />}
        {counts && <Funnel {...counts} />}
        <TimeAdjustment counts={counts} index={check?.last?.time_index} />
      </StepFrame>
    </SplitPage>
  )
}
