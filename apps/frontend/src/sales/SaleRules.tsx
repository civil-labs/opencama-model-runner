/** The rules that say which sales count, as far as they can be chosen. */
import type { ProjectSettings } from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import { DateInput } from '../components/DateInput.tsx'
import { table } from '../components/table.ts'
import { count, day } from '../format.ts'
import { useProject } from '../projects/editor.ts'

const meanings = { valid: 'Valid', invalid: 'Invalid', ignored: 'Ignored' }
type Meaning = keyof typeof meanings

export function meaningOf({ valid_codes, invalid_codes }: ProjectSettings['sales'], id: string) {
  return valid_codes.includes(id) ? 'valid' : invalid_codes.includes(id) ? 'invalid' : 'ignored'
}

export function withMeaning(settings: ProjectSettings, id: string, meaning: Meaning) {
  const { valid_codes, invalid_codes } = settings.sales
  const others = (codes: string[]) => codes.filter((code) => code !== id)
  return {
    ...settings,
    sales: {
      ...settings.sales,
      valid_codes: [...others(valid_codes), ...(meaning === 'valid' ? [id] : [])],
      invalid_codes: [...others(invalid_codes), ...(meaning === 'invalid' ? [id] : [])],
    },
  }
}

export function SaleRules() {
  const { project, settings, edit } = useProject()
  const { transfer_codes: codes, sales_since } = project.dataset.summary
  const zone = settings.time_zone
  return (
    <>
      <h2>Which sales count</h2>
      <p>
        A sale also has to have a price, and transfer one whole parcel that still exists and whose
        building has a recorded size.
      </p>
      <p>
        <label>
          Use sales from{' '}
          <DateInput
            value={settings.sales.window_start}
            onChange={(window_start) =>
              edit((s) => ({ ...s, sales: { ...s.sales, window_start } }))
            }
          />
        </label>{' '}
        to the valuation date, {day(`${settings.valuation_date}T00:00:00Z`, 'UTC')}. The dataset
        has sales since {day(sales_since, zone)}.
      </p>
      {codes.length === 0 ? (
        <p>The sales in this dataset have no codes.</p>
      ) : (
        <>
          <p>
            A sale with an invalid code is left out. If any code is valid, a sale also needs a valid
            one.
          </p>
          <table {...stylex.props(table.table)}>
            <thead>
              <tr>
                <th scope="col" {...stylex.props(table.cell)}>
                  Sale code
                </th>
                <th scope="col" {...stylex.props(table.cell, table.number)}>
                  Sales
                </th>
                <th scope="col" {...stylex.props(table.cell)}>
                  Meaning
                </th>
              </tr>
            </thead>
            <tbody>
              {codes.map(({ id, name, description, sales }) => (
                <tr key={id}>
                  <th scope="row" {...stylex.props(table.cell)}>
                    {name}
                    {description && description !== name && `: ${description}`}
                  </th>
                  <td {...stylex.props(table.cell, table.number)}>{count(sales)}</td>
                  <td {...stylex.props(table.cell)}>
                    <select
                      aria-label={`Meaning of ${name}`}
                      value={meaningOf(settings.sales, id)}
                      onChange={({ target }) =>
                        edit((s) => withMeaning(s, id, target.value as Meaning))
                      }
                    >
                      {Object.entries(meanings).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </>
  )
}
