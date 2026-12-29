import { Link, useNavigate } from '@tanstack/react-router'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { RatioTable } from '../evaluate/RatioTable.tsx'
import { count, moment } from '../format.ts'
import { useProject } from '../projects/editor.ts'
import { SplitPage } from '../projects/SplitPage.tsx'
import { StepFrame } from '../projects/StepFrame.tsx'
import { RunSettings } from '../results/RunSettings.tsx'
import { useRun, type RunResult } from '../results/useRun.ts'
import { ValueMap } from '../results/ValueMap.tsx'
import { modelName, runName, useRuns, type Run } from '../runs/useRuns.ts'

/** Shows a run's results, or the last finished one's. */
export function ResultsStep({ runId }: { runId: string | undefined }) {
  const { project } = useProject()
  const { data, error } = useRuns()
  const runs = data?.filter(({ state }) => state === 'succeeded') ?? []
  const run = runId ? runs.find(({ id }) => id === runId) : runs[0]
  if (!run) {
    const toModels = (
      <Link to="/projects/$projectId/$step" params={{ projectId: project.id, step: 'models' }}>
        Run the models
      </Link>
    )
    return (
      <StepFrame step="results">
        {error ? (
          <ErrorAlert error={error} />
        ) : !data ? (
          <p>Loading…</p>
        ) : runId ? (
          <p>There is no finished run like this.</p>
        ) : (
          <p>{toModels} first. Results show up here when a run has finished.</p>
        )}
      </StepFrame>
    )
  }
  return <Results key={run.id} run={run} runs={runs} />
}

function Results({ run, runs }: { run: Run; runs: readonly Run[] }) {
  const { project } = useProject()
  const navigate = useNavigate()
  const { data, error } = useRun(run.id)
  const choose = (id: string) =>
    navigate({
      to: '/projects/$projectId/$step',
      params: { projectId: project.id, step: 'results' },
      search: { run: id },
    })
  const picker = (
    <p>
      <label>
        Run{' '}
        <select value={run.id} onChange={({ target }) => void choose(target.value)}>
          {runs.map((each) => (
            <option key={each.id} value={each.id}>
              {runName(each)}, {moment(each.createdAt)}
            </option>
          ))}
        </select>
      </label>
    </p>
  )
  const step = (
    <StepFrame step="results" before={picker}>
      {!run.isCurrent && (
        <p>⚠ The project has changed since this run, so these aren&apos;t its latest settings.</p>
      )}
      {error && <ErrorAlert error={error} />}
      {data ? <Figures run={data} /> : !error && <p>Loading…</p>}
    </StepFrame>
  )
  return data ? <SplitPage beside={<ValueMap run={data} />}>{step}</SplitPage> : step
}

function Figures({ run }: { run: RunResult }) {
  const { project } = useProject()
  const file = (format: string) => `/api/runs/${run.id}/values.${format}`
  return (
    <>
      <h2>Values</h2>
      <p>
        {count(run.valuedParcels)} parcels got a value. Download them as{' '}
        <a href={file('csv')} download>
          CSV
        </a>{' '}
        or{' '}
        <a href={file('parquet')} download>
          Parquet
        </a>
        .
      </p>
      <h2>How the models did</h2>
      <p>
        Each sale was predicted by models that hadn&apos;t seen it, and a ratio is that prediction
        divided by the price. The existing values are judged on the same sales. The{' '}
        <Link to="/projects/$projectId/$step" params={{ projectId: project.id, step: 'evaluate' }}>
          Evaluate step
        </Link>{' '}
        explains the figures.
      </p>
      {run.groups.map(({ id, name, category, finalModel, studies }) => (
        <section key={id} aria-label={name}>
          <h3>{name}</h3>
          {finalModel === null ? (
            <p>It had too few sales, so its parcels got no value in this run.</p>
          ) : (
            <>
              <RatioTable
                label={`How the models did on ${name}`}
                of="Model"
                rows={studies
                  .toSorted((a, b) => ORDER.indexOf(a.model) - ORDER.indexOf(b.model))
                  .map(({ model, study }) => ({
                    id: model,
                    name: modelName(model) + (model === finalModel ? ' (final values)' : ''),
                    category,
                    study,
                  }))}
              />
              <Unjudged studies={studies} />
            </>
          )}
        </section>
      ))}
      <RunSettings run={run} />
    </>
  )
}

/** A ratio needs a value above zero, which a model can fail to give a sale. */
function Unjudged({ studies }: Pick<RunResult['groups'][number], 'studies'>) {
  const all = Math.max(...studies.map(({ study }) => study.sales))
  return studies
    .filter(({ study }) => study.sales < all)
    .map(({ model, study }) => (
      <p key={model}>
        {modelName(model)}: the figures leave out {count(all - study.sales)} of the {count(all)}{' '}
        sales, with no value above zero.
      </p>
    ))
}

const ORDER = ['lightgbm', 'mra', 'multi_mra', 'ensemble', 'existing']
