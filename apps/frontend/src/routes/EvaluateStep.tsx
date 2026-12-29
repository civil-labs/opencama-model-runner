import { categories, STANDARDS, type Category } from '@model-runner/contracts'
import * as stylex from '@stylexjs/stylex'
import { Link } from '@tanstack/react-router'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { RatioMap } from '../evaluate/RatioMap.tsx'
import { RatioTable } from '../evaluate/RatioTable.tsx'
import { count } from '../format.ts'
import { useProject } from '../projects/editor.ts'
import { SplitPage } from '../projects/SplitPage.tsx'
import { StepFrame } from '../projects/StepFrame.tsx'
import { useSalesCheck, type SalesCheck } from '../sales/useSalesCheck.ts'
import { spacing } from '../theme/tokens.stylex.ts'

type Last = NonNullable<SalesCheck['last']>

const styles = stylex.create({
  list: { display: 'grid', gap: spacing.small, margin: 0, padding: 0, listStyle: 'none' },
})

export function EvaluateStep() {
  const { project } = useProject()
  const { data: check, error } = useSalesCheck()
  if (!project.dataset.summary.has_valuation) {
    return (
      <StepFrame step="evaluate">
        <p>This dataset was made without a valuation, so there are no existing values to compare.</p>
      </StepFrame>
    )
  }
  const last = check?.last
  const toSales = (
    <Link to="/projects/$projectId/$step" params={{ projectId: project.id, step: 'sales' }}>
      Check sales
    </Link>
  )
  if (!last?.evaluate) {
    return (
      <StepFrame step="evaluate">
        {error ? (
          <ErrorAlert error={error} />
        ) : check ? (
          <p>{toSales} first. This step uses the sales that are left.</p>
        ) : (
          <p>Loading…</p>
        )}
      </StepFrame>
    )
  }
  return (
    <SplitPage beside={<RatioMap checkId={last.id} />}>
      <StepFrame step="evaluate">
        {!last.isCurrent && (
          <p>⚠ These figures are from an out-of-date sales check. {toSales} again to update them.</p>
        )}
        <Studies evaluate={last.evaluate} checked={last.groups} />
        <Categories />
      </StepFrame>
    </SplitPage>
  )
}

function Studies(props: { evaluate: NonNullable<Last['evaluate']>; checked: Last['groups'] }) {
  const { evaluate, checked } = props
  const { groups } = useProject().settings
  const rows = groups.flatMap(({ id, name, category }) => {
    const study = evaluate[id]
    return study ? [{ id, name, category, study }] : []
  })
  const leftOut = rows.flatMap(({ id, name, study }) => {
    const changed = checked[id]?.changed_since_sale ?? 0
    return [
      ...(study.no_existing_value > 0
        ? [`${name}: ${count(study.no_existing_value)} with a building of no recorded value`]
        : []),
      ...(changed > 0 ? [`${name}: ${count(changed)} built on or cleared since the sale`] : []),
    ]
  })
  return (
    <>
      <h2>Existing values against prices</h2>
      <p>
        A ratio is a parcel&apos;s existing value, land and buildings together, divided by its
        price. Under each figure is its 90% interval, and in brackets the range that the IAAO
        recommends.
      </p>
      <RatioTable label="Existing values against prices" rows={rows} />
      <dl>
        <dt>Median ratio</dt>
        <dd>The middle ratio. At 1.00, values are neither high nor low overall.</dd>
        <dt>COD</dt>
        <dd>
          How far ratios are from the middle one, as a percent. Lower is more even. Below its range
          is suspect, since values may have been set to match the sales.
        </dd>
        <dt>PRD</dt>
        <dd>
          Above 1, expensive parcels may be valued low compared with cheap ones. The IAAO no longer
          judges by it.
        </dd>
        <dt>PRB</dt>
        <dd>How much ratios change each time value doubles. Below 0, expensive ones are valued low.</dd>
      </dl>
      {leftOut.length > 0 && (
        <>
          <h2>Used sales left out of these figures</h2>
          <ul>
            {leftOut.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </>
      )}
    </>
  )
}

function Categories() {
  const { settings, edit } = useProject()
  const change = (id: string, category: Category) =>
    edit((s) => ({
      ...s,
      groups: s.groups.map((group) => (group.id === id ? { ...group, category } : group)),
    }))
  return (
    <>
      <h2>Property categories</h2>
      <p>The IAAO recommends other ranges for other kinds of property.</p>
      <ul {...stylex.props(styles.list)}>
        {settings.groups.map(({ id, name, category }) => (
          <li key={id}>
            <label>
              {name}{' '}
              <select
                value={category}
                onChange={({ target }) => change(id, target.value as Category)}
              >
                {categories.map((value) => (
                  <option key={value} value={value}>
                    {STANDARDS[value].name}
                  </option>
                ))}
              </select>
            </label>
          </li>
        ))}
      </ul>
    </>
  )
}
