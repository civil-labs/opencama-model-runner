import * as stylex from '@stylexjs/stylex'
import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, useRouteContext } from '@tanstack/react-router'
import { table } from '../components/table.ts'
import { day } from '../format.ts'

export function ProjectsPage() {
  const { trpc } = useRouteContext({ from: '__root__' })
  const { data: projects } = useSuspenseQuery(trpc.projects.list.queryOptions())
  return (
    <>
      <h1>Projects</h1>
      <p>
        <Link to="/projects/new">New project</Link>
      </p>
      {projects.length === 0 ? (
        <p>There are no projects yet.</p>
      ) : (
        <table {...stylex.props(table.table)}>
          <thead>
            <tr>
              {['Name', 'Owner', 'Data as of', 'Last changed'].map((heading) => (
                <th key={heading} scope="col" {...stylex.props(table.cell)}>
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {projects.map(({ id, name, owner, mine, legalAsOf, updatedAt }) => (
              <tr key={id}>
                <td {...stylex.props(table.cell)}>
                  <Link to="/projects/$projectId/$step" params={{ projectId: id, step: 'data' }}>
                    {name}
                  </Link>
                </td>
                <td {...stylex.props(table.cell)}>{mine ? 'You' : (owner ?? 'Someone else')}</td>
                <td {...stylex.props(table.cell)}>{day(legalAsOf)}</td>
                <td {...stylex.props(table.cell)}>{day(updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}
