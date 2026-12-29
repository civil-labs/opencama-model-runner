/** All sales, how many each rule left out, and those used. */
import { saleStatuses, type SaleStatus } from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import { table } from '../components/table.ts'
import { count } from '../format.ts'
import { STATUS } from './statuses.ts'
import type { Counts, SaleCounts } from './useSaleCounts.ts'

const styles = stylex.create({
  // Many groups make it wide.
  scroll: { overflowX: 'auto' },
  used: { fontWeight: 'bold' },
})

const total = (counts: Counts) => Object.values(counts).reduce((sum, n) => sum + n, 0)

export function Funnel({ groups, noGroup }: SaleCounts) {
  const columns = [
    ...groups.map(({ id, name, counts }) => ({ id, name, counts })),
    ...(total(noGroup) > 0 ? [{ id: '', name: 'No group', counts: noGroup }] : []),
  ]
  const row = (name: string, of: (counts: Counts) => number, isUsed = false) => {
    const each = columns.map(({ id, counts }) => [id, of(counts)] as const)
    const all = each.reduce((sum, [, n]) => sum + n, 0)
    if (all === 0 && !isUsed) return null
    return (
      <tr key={name} {...stylex.props(isUsed && styles.used)}>
        <th scope="row" {...stylex.props(table.cell)}>
          {name}
        </th>
        <td {...stylex.props(table.cell, table.number)}>{count(all)}</td>
        {each.map(([id, n]) => (
          <td key={id} {...stylex.props(table.cell, table.number)}>
            {count(n)}
          </td>
        ))}
      </tr>
    )
  }
  const leftOut = saleStatuses.filter((status): status is SaleStatus => status !== 'used')
  return (
    <div {...stylex.props(styles.scroll)}>
      <table aria-label="Sales used and left out" {...stylex.props(table.table)}>
        <thead>
          <tr>
            <td {...stylex.props(table.cell)} />
            {['All', ...columns.map(({ name }) => name)].map((name, i) => (
              <th key={i} scope="col" {...stylex.props(table.cell, table.number)}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {row('All sales', total)}
          {leftOut.map((status) => row(STATUS[status], (counts) => counts[status] ?? 0))}
          {row(STATUS.used, (counts) => counts.used ?? 0, true)}
        </tbody>
      </table>
    </div>
  )
}
