import type { ProjectSettings } from '@model-runner/contracts'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Refusal, withProject } from '../test/backend.ts'
import { open } from '../test/open.tsx'
import { exampleProject, PROJECT } from '../test/project.ts'
import { newGroup } from './GroupsStep.tsx'

afterEach(() => vi.unstubAllGlobals())

const { settings, dataset } = exampleProject
const group = (name: string, changes = {}) => ({
  ...newGroup([], dataset.summary.fields),
  id: name.toLowerCase(),
  name,
  conditions: [{ field: 'land_use', op: 'is_one_of' as const, values: [name] }],
  modeled: true,
  ...changes,
})
const variable = (name: string, label: string, has = 100) => ({
  name,
  label,
  type: 'number',
  area: false,
  has,
  of: 100,
  values: 12,
  fitsLinear: has === 100,
})
const found = (id: string) => ({
  id,
  variables: [variable('size', 'Size'), variable('beds', 'Bedrooms', 98)],
  usual: { linear: ['size'], ml: ['size', 'beds'] },
})

function openVariables(groups = [group('Houses'), group('Shops')], project = {}) {
  const api = withProject(
    { settings: { ...settings, groups }, ...project },
    { 'properties.variables': () => groups.map(({ id }) => found(id)) },
  )
  open(`/projects/${PROJECT}/variables`)
  const lists = () => {
    const [sent] = api.inputs('projects.save').slice(-1) as { settings: ProjectSettings }[]
    return sent?.settings.groups.map((g) => [g.linear_variables, g.ml_variables])
  }
  return { ...api, lists }
}
const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name })

describe('the Variables step', () => {
  it("can't be confirmed before new groups have their usual variables", async () => {
    const refuse = () => {
      throw new Refusal(404, 'Not now')
    }
    const groups = [group('Houses')]
    withProject({ settings: { ...settings, groups } }, { 'properties.variables': refuse })
    open(`/projects/${PROJECT}/variables`)
    await screen.findByText(/Not now/)
    const confirm = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Confirm' })
    expect(confirm().disabled).toBe(true)
    cleanup()

    const { lists } = openVariables(groups)
    await waitFor(() => expect(confirm().disabled).toBe(false))
    expect(lists()).toEqual([[['size'], ['size', 'beds']]])
  })

  it('starts new groups with the usual variables, and leaves the others alone', async () => {
    const { lists } = openVariables([group('Houses'), group('Shops', { ml_variables: ['size'] })])
    await waitFor(() =>
      expect(lists()).toEqual([
        [['size'], ['size', 'beds']],
        [[], ['size']],
      ]),
    )
    expect(box('Bedrooms in machine learning').checked).toBe(true)
  })

  it("keeps a field with blanks out of linear models, unless it's to take it out", async () => {
    const chosen = { linear_variables: ['beds'], ml_variables: ['size'] }
    openVariables([group('Houses'), group('Shops', chosen)])
    await screen.findByText('Has blanks')
    expect(box('Bedrooms in linear models').disabled).toBe(true)
    expect(screen.getByText('98%')).toBeDefined()
    fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), { target: { value: 'shops' } })
    expect(box('Bedrooms in linear models').disabled).toBe(false)
    fireEvent.click(box('Bedrooms in linear models'))
    expect(box('Bedrooms in linear models').disabled).toBe(true)
  })

  it('lets everyone choose which group to look at, and changes nothing for them', async () => {
    const { inputs } = openVariables(undefined, { mine: false })
    await screen.findByRole('table', { name: 'Variables for Houses' })
    const picker = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Group' })
    expect(picker.matches(':disabled')).toBe(false)
    fireEvent.change(picker, { target: { value: 'shops' } })
    expect(screen.getByRole('table', { name: 'Variables for Shops' })).toBeDefined()
    expect(box('Size in linear models').matches(':disabled')).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(inputs('projects.save')).toEqual([])
  })
})
