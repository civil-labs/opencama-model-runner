/** How a group's prices moved, against the valuation date's. */
import * as stylex from '@stylexjs/stylex'
import { useState, type PointerEvent } from 'react'
import { table } from '../components/table.ts'

const WIDTH = 360
const HEIGHT = 130
const PLOT = { left: 44, right: 352, top: 22, bottom: 108 }
const LINE = '#257de0'
const GRID = '#e5e7eb'
const INK = '#4b5563'

const styles = stylex.create({
  chart: { display: 'block', width: '100%', maxWidth: '26rem' },
  figure: { margin: 0 },
})

export interface IndexMonth {
  month: string
  /** What a price then is multiplied by to bring it to the valuation date. */
  factor: number
}

const monthName = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString(undefined, {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
const share = (value: number) => `${Math.round(value * 100)}%`

/** Prices in each month, as a share of the valuation date's. */
export const levels = (months: readonly IndexMonth[]) =>
  months.map(({ month, factor }) => ({ month, level: 1 / factor }))

/** Round numbers that take in every level, and 100%. */
export function ticksFor(values: readonly number[]): number[] {
  const low = Math.min(1, ...values)
  const high = Math.max(1, ...values)
  const step = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10].find((s) => (high - low) / s <= 3) ?? 25
  const first = Math.floor(low / step + 1e-9)
  const last = Math.max(Math.ceil(high / step - 1e-9), first + 1)
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step)
}

export function IndexChart({ group, months }: { group: string; months: readonly IndexMonth[] }) {
  const [hovered, setHovered] = useState<number | null>(null)
  const points = levels(months)
  if (points.length < 2) return null
  const ticks = ticksFor(points.map(({ level }) => level))
  const [low, high] = [ticks[0]!, ticks.at(-1)!]
  const x = (i: number) => PLOT.left + (i / (points.length - 1)) * (PLOT.right - PLOT.left)
  const y = (level: number) =>
    PLOT.bottom - ((level - low) / (high - low)) * (PLOT.bottom - PLOT.top)
  const onMove = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const at = ((event.clientX - box.left) / box.width) * WIDTH
    const i = Math.round(((at - PLOT.left) / (PLOT.right - PLOT.left)) * (points.length - 1))
    setHovered(Math.min(Math.max(i, 0), points.length - 1))
  }
  const shown = hovered === null ? undefined : points[hovered]
  const [first, last] = [points[0]!, points.at(-1)!]
  return (
    <figure {...stylex.props(styles.figure)}>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={`${group}: prices were ${share(first.level)} of the valuation date's in ${monthName(first.month)}, and ${share(last.level)} in ${monthName(last.month)}`}
        onPointerMove={onMove}
        onPointerLeave={() => setHovered(null)}
        fontSize="11"
        fill={INK}
        {...stylex.props(styles.chart)}
      >
        <text x="0" y="11">
          {shown && hovered !== null
            ? `${monthName(shown.month)}: ${share(shown.level)}`
            : "Price level, as a share of the valuation date's"}
        </text>
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={PLOT.left} x2={PLOT.right} y1={y(tick)} y2={y(tick)} stroke={GRID} />
            <text x={PLOT.left - 6} y={y(tick) + 4} textAnchor="end">
              {share(tick)}
            </text>
          </g>
        ))}
        <line
          x1={PLOT.left}
          x2={PLOT.right}
          y1={y(1)}
          y2={y(1)}
          stroke={INK}
          strokeWidth="1.5"
          strokeDasharray="6 4"
        />
        <polyline
          points={points.map(({ level }, i) => `${x(i)},${y(level)}`).join(' ')}
          fill="none"
          stroke={LINE}
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        {shown && hovered !== null && (
          <>
            <line
              x1={x(hovered)}
              x2={x(hovered)}
              y1={PLOT.top}
              y2={PLOT.bottom}
              stroke={INK}
              strokeWidth="1"
            />
            <circle
              cx={x(hovered)}
              cy={y(shown.level)}
              r="4"
              fill={LINE}
              stroke="white"
              strokeWidth="2"
            />
          </>
        )}
        <text x={PLOT.left} y={HEIGHT - 6}>
          {monthName(first.month)}
        </text>
        <text x={PLOT.right} y={HEIGHT - 6} textAnchor="end">
          {monthName(last.month)}
        </text>
      </svg>
      <details>
        <summary>As a table</summary>
        <table aria-label={`${group}: price level by month`} {...stylex.props(table.table)}>
          <thead>
            <tr>
              <th scope="col" {...stylex.props(table.cell)}>
                Month
              </th>
              <th scope="col" {...stylex.props(table.cell, table.number)}>
                Price level
              </th>
            </tr>
          </thead>
          <tbody>
            {points.map(({ month, level }) => (
              <tr key={month}>
                <th scope="row" {...stylex.props(table.cell)}>
                  {monthName(month)}
                </th>
                <td {...stylex.props(table.cell, table.number)}>{share(level)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  )
}
