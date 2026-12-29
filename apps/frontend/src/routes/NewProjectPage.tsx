/** Choosing a civil-os dataset, or asking for a new one, and starting a project from it. */
import * as stylex from '@stylexjs/stylex'
import {
  skipToken,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { useNavigate, useRouteContext } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { ErrorAlert } from '../components/ErrorAlert.tsx'
import { table } from '../components/table.ts'
import { browserTimeZone, TimeZoneSelect } from '../components/TimeZoneSelect.tsx'
import { day } from '../format.ts'
import { spacing } from '../theme/tokens.stylex.ts'

const POLL_MS = 1500

const styles = stylex.create({
  form: { display: 'grid', justifyItems: 'start', gap: spacing.small, maxWidth: '32rem' },
  label: { display: 'grid', gap: '0.25rem' },
})

export function NewProjectPage() {
  // Our own ID, once a dataset is chosen.
  const [datasetId, setDatasetId] = useState<string | null>(null)
  return (
    <>
      <h1>New project</h1>
      <h2>1. Choose a dataset</h2>
      <p>
        A dataset is a copy of civil-os&apos;s parcels, buildings and sales, as they were on one
        date.
      </p>
      <Datasets chosen={datasetId} onChoose={setDatasetId} />
      <NewDataset />
      {datasetId !== null && <Start key={datasetId} datasetId={datasetId} />}
    </>
  )
}

const statuses = {
  downloading: 'Downloading',
  importing: 'Importing',
  ready: 'Ready',
  failed: 'Failed',
}

function Datasets(props: { chosen: string | null; onChoose: (datasetId: string) => void }) {
  const { chosen, onChoose } = props
  const { trpc } = useRouteContext({ from: '__root__' })
  const queryClient = useQueryClient()
  const list = useInfiniteQuery(
    trpc.datasets.list.infiniteQueryOptions(
      {},
      { getNextPageParam: ({ next }) => next },
    ),
  )
  const bringIn = useMutation(
    trpc.datasets.import.mutationOptions({
      onSuccess: ({ id }) => {
        onChoose(id)
        void queryClient.invalidateQueries(trpc.datasets.list.infiniteQueryFilter())
        void queryClient.invalidateQueries(trpc.datasets.get.queryFilter({ id }))
      },
    }),
  )
  if (list.error) return <ErrorAlert error={list.error} />
  if (!list.data) return <p>Loading…</p>
  const datasets = list.data.pages.flatMap((page) => page.datasets)
  if (datasets.length === 0) return <p>civil-os has no datasets yet. Make one below.</p>
  return (
    <>
      <table {...stylex.props(table.table)}>
        <thead>
          <tr>
            {['Data as of', 'Sales since', 'Existing values', 'Here', ''].map((heading) => (
              <th key={heading} scope="col" {...stylex.props(table.cell)}>
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {datasets.map(({ civilOsDatasetId, legalAsOf, salesSince, hasValuation, here }) => (
            <tr key={civilOsDatasetId}>
              <td {...stylex.props(table.cell)}>{legalAsOf ? day(legalAsOf) : 'Unknown'}</td>
              <td {...stylex.props(table.cell)}>{salesSince ? day(salesSince) : 'Unknown'}</td>
              <td {...stylex.props(table.cell)}>{hasValuation ? 'Yes' : 'No'}</td>
              <td {...stylex.props(table.cell)}>{here ? statuses[here.status] : 'Not yet'}</td>
              <td {...stylex.props(table.cell)}>
                <button
                  type="button"
                  aria-pressed={here !== null && here.id === chosen}
                  disabled={bringIn.isPending}
                  onClick={() => {
                    // Choosing one that failed tries it again.
                    if (here && here.status !== 'failed') onChoose(here.id)
                    else bringIn.mutate({ civilOsDatasetId })
                  }}
                >
                  {here !== null && here.id === chosen ? 'Chosen' : 'Choose'}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.hasNextPage && (
        <button
          type="button"
          disabled={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          Show more
        </button>
      )}
      {bringIn.error && <ErrorAlert error={bringIn.error} />}
    </>
  )
}

/** Midnight here on a date from a date input. */
const midnight = (date: string) => new Date(`${date}T00:00`).toISOString()

function NewDataset() {
  const { trpc } = useRouteContext({ from: '__root__' })
  const queryClient = useQueryClient()
  const valuations = useQuery(trpc.datasets.valuations.queryOptions())
  const request = useMutation(trpc.datasets.request.mutationOptions())
  const operationId = request.data?.operationId
  const operation = useQuery({
    ...trpc.datasets.operation.queryOptions(operationId ? { id: operationId } : skipToken),
    refetchInterval: ({ state }) => (state.data?.done ? false : POLL_MS),
  })
  const { data, error } = operation
  const made = data?.civilOsDatasetId
  useEffect(() => {
    if (made) void queryClient.invalidateQueries(trpc.datasets.list.infiniteQueryFilter())
  }, [made, queryClient, trpc])

  function submit(form: FormData) {
    const value = (name: string) => {
      const given = form.get(name)
      return typeof given === 'string' ? given : ''
    }
    request.mutate({
      salesSince: midnight(value('salesSince')),
      ...(value('legalAsOf') && { legalAsOf: midnight(value('legalAsOf')) }),
      ...(value('valuationId') && { valuationId: value('valuationId') }),
    })
  }

  const working = request.isPending || (operationId !== undefined && !data?.done && !error)
  return (
    <details>
      <summary>Make a new dataset</summary>
      <form
        {...stylex.props(styles.form)}
        onSubmit={(event) => {
          event.preventDefault()
          submit(new FormData(event.currentTarget))
        }}
      >
        <label {...stylex.props(styles.label)}>
          Parcels as of (today, if left blank)
          <input type="date" name="legalAsOf" />
        </label>
        <label {...stylex.props(styles.label)}>
          Sales since
          <input type="date" name="salesSince" required />
        </label>
        <label {...stylex.props(styles.label)}>
          Existing values to compare with
          <select name="valuationId">
            <option value="">None</option>
            {valuations.data?.map(({ id, valuedAt }) => (
              <option key={id} value={id}>
                {valuedAt ? `Valuation of ${day(valuedAt)}` : id}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={working}>
          Make it
        </button>
      </form>
      {working && (
        <p role="status">
          civil-os is making it…{' '}
          {typeof data?.progress === 'number' && <progress value={data.progress} />}
        </p>
      )}
      {data?.state === 'succeeded' && <p role="status">It&apos;s ready to choose above.</p>}
      {(data?.state === 'failed' || data?.state === 'cancelled') && (
        <p role="alert">civil-os couldn&apos;t make this dataset. Try again.</p>
      )}
      {[request.error, error, valuations.error].map(
        (problem, i) => problem && <ErrorAlert key={i} error={problem} />,
      )}
    </details>
  )
}

/** Follows the import, then takes the project's name. */
function Start({ datasetId }: { datasetId: string }) {
  const { trpc } = useRouteContext({ from: '__root__' })
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [timeZone, setTimeZone] = useState(browserTimeZone)
  const { data: dataset, error } = useQuery({
    ...trpc.datasets.get.queryOptions({ id: datasetId }),
    refetchInterval: ({ state: { data } }) =>
      data?.status === 'ready' || data?.status === 'failed' ? false : POLL_MS,
  })
  const create = useMutation(
    trpc.projects.create.mutationOptions({
      onSuccess: async ({ id }) => {
        await queryClient.invalidateQueries(trpc.projects.list.queryFilter())
        await navigate({
          to: '/projects/$projectId/$step',
          params: { projectId: id, step: 'data' },
        })
      },
    }),
  )
  const status = dataset?.status
  useEffect(() => {
    // The list above shows it too.
    if (status) void queryClient.invalidateQueries(trpc.datasets.list.infiniteQueryFilter())
  }, [status, queryClient, trpc])
  if (error) return <ErrorAlert error={error} />
  if (!dataset) return <p>Loading…</p>
  if (dataset.status === 'failed') {
    return <p role="alert">{dataset.error ?? "The dataset couldn't be imported."}</p>
  }
  if (dataset.status !== 'ready') {
    return (
      <p role="status">
        {dataset.status === 'downloading'
          ? 'Downloading the dataset from civil-os…'
          : 'Importing the dataset…'}
      </p>
    )
  }
  return (
    <>
      <h2>2. Start the project</h2>
      <form
        {...stylex.props(styles.form)}
        onSubmit={(event) => {
          event.preventDefault()
          create.mutate({ name, datasetId, timeZone })
        }}
      >
        <label {...stylex.props(styles.label)}>
          Name
          <input value={name} maxLength={120} required onChange={(e) => setName(e.target.value)} />
        </label>
        <label {...stylex.props(styles.label)}>
          Time zone of the parcels
          <TimeZoneSelect value={timeZone} onChange={setTimeZone} />
        </label>
        <button type="submit" disabled={create.isPending || name.trim() === ''}>
          Create project
        </button>
        {create.error && <ErrorAlert error={create.error} />}
      </form>
    </>
  )
}
