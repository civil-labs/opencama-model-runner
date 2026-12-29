import type { AppRouter } from '@model-runner/backend/api'
import type { SaleStatus } from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import type { inferRouterOutputs } from '@trpc/server'
import { table } from '../components/table.ts'
import { day, dollars } from '../format.ts'
import { useProject } from '../projects/editor.ts'
import { STATUS } from './statuses.ts'

type Sale = inferRouterOutputs<AppRouter>['sales']['list']['sales'][number]

/** Keeping a sale does nothing about these. */
const KEEP_CANNOT_HELP: ReadonlySet<SaleStatus> = new Set<SaleStatus>([
  'price',
  'several_parcels',
  'partial',
  'window',
  'retired_parcel',
  'no_building_size',
  'no_group',
  'other',
])

const styles = stylex.create({
  text: { marginBlock: '0.25rem' },
  date: { whiteSpace: 'nowrap' },
  address: { minWidth: '9rem' },
})

interface Props {
  sale: Sale
  /** Names, by ID. */
  codes: ReadonlyMap<string, string>
  onShow: (parcelId: string) => void
}

export function SaleRow({ sale, codes, onShow }: Props) {
  const { status, flags, soldOn, price, adjustedPrice } = sale
  return (
    <tr>
      <td {...stylex.props(table.cell, styles.date)}>{day(`${soldOn}T00:00:00Z`, 'UTC')}</td>
      <td {...stylex.props(table.cell, styles.address)}>
        <button type="button" title="Show it on the map" onClick={() => onShow(sale.parcelId)}>
          {sale.address ?? 'No address'}
        </button>
        {sale.parcels > 1 && ` and ${sale.parcels - 1} more`}
      </td>
      <td {...stylex.props(table.cell, table.number)}>
        {price === null ? '–' : dollars(price)}
        {adjustedPrice !== null && adjustedPrice !== price && (
          <p {...stylex.props(styles.text)}>{dollars(adjustedPrice)} adjusted</p>
        )}
      </td>
      <td {...stylex.props(table.cell)}>
        {sale.codes.map((id) => codes.get(id) ?? id).join(', ') || '–'}
      </td>
      <td {...stylex.props(table.cell)}>
        {STATUS[status]}
        {flags.map((flag) => (
          <p key={flag} {...stylex.props(styles.text)}>
            {flag}
          </p>
        ))}
      </td>
      <td {...stylex.props(table.cell)}>
        <Decision sale={sale} />
      </td>
    </tr>
  )
}

function Decision({ sale }: { sale: Sale }) {
  const { project, isSaved, decide } = useProject()
  const { id: saleId, decision, status } = sale
  if (!project.mine) {
    if (!decision) return '–'
    return (
      <>
        {decision.choice === 'keep' ? 'Keep' : 'Exclude'}
        {decision.note && `: ${decision.note}`}
      </>
    )
  }
  const button = (choice: 'keep' | 'exclude', label: string) => {
    const chosen = decision?.choice === choice
    const useless = choice === 'keep' && !chosen && KEEP_CANNOT_HELP.has(status)
    return (
      <button
        type="button"
        aria-pressed={chosen}
        disabled={!isSaved || useless}
        title={useless ? "Keeping it doesn't get past this rule" : undefined}
        onClick={() =>
          decide(saleId, chosen ? null : { choice, note: decision?.note ?? null })
        }
      >
        {label}
      </button>
    )
  }
  return (
    <>
      {button('keep', 'Keep')} {button('exclude', 'Exclude')}
      {decision && (
        <input
          key={decision.note}
          aria-label="Note"
          placeholder="Note"
          size={10}
          maxLength={500}
          defaultValue={decision.note ?? ''}
          disabled={!isSaved}
          onBlur={({ target }) => {
            const note = target.value.trim() || null
            if (note !== decision.note) decide(saleId, { choice: decision.choice, note })
          }}
        />
      )}
    </>
  )
}
