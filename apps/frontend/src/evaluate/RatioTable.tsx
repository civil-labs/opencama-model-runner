/** Ratio studies, one to a row, judged against each one's property category. */
import type { AppRouter } from '@model-runner/backend/api'
import {
  judge,
  MIN_SALES_TO_JUDGE,
  rangeFor,
  type Category,
  type JudgedFigure,
} from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import type { inferRouterOutputs } from '@trpc/server'
import { table } from '../components/table.ts'
import { count } from '../format.ts'

type Last = NonNullable<inferRouterOutputs<AppRouter>['sales']['check']['last']>
export type RatioStudy = Omit<NonNullable<Last['evaluate']>[string], 'no_existing_value'>
type Figure = 'median' | 'cod' | 'prd' | 'prb'

const FIGURES: Record<Figure, { name: string; digits: number }> = {
  median: { name: 'Median ratio', digits: 2 },
  cod: { name: 'COD', digits: 1 },
  prd: { name: 'PRD', digits: 2 },
  prb: { name: 'PRB', digits: 3 },
}
const figures = Object.keys(FIGURES) as Figure[]

const styles = stylex.create({
  sales: { fontWeight: 'normal' },
  detail: { display: 'block', fontSize: '0.75rem', whiteSpace: 'nowrap' },
})

interface Row {
  id: string
  name: string
  category: Category
  study: RatioStudy
}

interface Props {
  label: string
  /** What each row is about. */
  of?: string
  rows: readonly Row[]
}

export function RatioTable({ label, of = 'Group', rows }: Props) {
  return (
    <div {...stylex.props(table.scroll)}>
      <table aria-label={label} {...stylex.props(table.table)}>
        <thead>
          <tr>
            <th scope="col" {...stylex.props(table.cell, table.pinned)}>
              {of}
            </th>
            {figures.map((figure) => (
              <th key={figure} scope="col" {...stylex.props(table.cell, table.number)}>
                {FIGURES[figure].name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ id, name, category, study }) => (
            <tr key={id}>
              <th scope="row" {...stylex.props(table.cell, table.pinned)}>
                {name}
                <span {...stylex.props(styles.detail, styles.sales)}>
                  {count(study.sales)} {study.sales === 1 ? 'sale' : 'sales'}
                  {study.sales < MIN_SALES_TO_JUDGE && ', too few to judge'}
                </span>
              </th>
              {figures.map((figure) => (
                <Cell key={figure} figure={figure} study={study} category={category} />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Cell(props: { figure: Figure; study: RatioStudy; category: Category }) {
  const { figure, study, category } = props
  const found = study[figure]
  const { digits } = FIGURES[figure]
  const text = (value: number) => value.toFixed(digits)
  const { low, high } = found ?? {}
  return (
    <td {...stylex.props(table.cell, table.number)}>
      {found ? text(found.value) : '–'}
      {typeof low === 'number' && typeof high === 'number' && (
        <span {...stylex.props(styles.detail)}>
          {text(low)} to {text(high)}
        </span>
      )}
      {found && figure !== 'prd' && (
        <Judged figure={figure} value={found.value} sales={study.sales} category={category} />
      )}
    </td>
  )
}

interface JudgedProps {
  figure: JudgedFigure
  value: number
  sales: number
  category: Category
}

function Judged({ figure, value, sales, category }: JudgedProps) {
  const verdict = judge(figure, value, { sales, category })
  if (!verdict) return null
  const [low, high] = rangeFor(figure, category)
  return (
    <>
      <span {...stylex.props(styles.detail)}>{verdict === 'met' ? '✓ Met' : '✗ Missed'}</span>
      <span {...stylex.props(styles.detail)}>
        ({low} to {high})
      </span>
    </>
  )
}
