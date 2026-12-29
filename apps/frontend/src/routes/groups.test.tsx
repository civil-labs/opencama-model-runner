import type { ModelGroup, ProjectSettings } from '@model-runner/contracts'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { newCondition, withOp } from '../groups/conditions.ts'
import { shownValue } from '../groups/labels.ts'
import { withProject } from '../test/backend.ts'
import { open } from '../test/open.tsx'
import { exampleProject, PROJECT } from '../test/project.ts'
import { newGroup } from './GroupsStep.tsx'

afterEach(() => vi.unstubAllGlobals())

const { settings } = exampleProject
const { fields } = exampleProject.dataset.summary
const group = (name: string, changes: Partial<ModelGroup> = {}): ModelGroup => ({
  ...newGroup([], fields),
  id: name.toLowerCase(),
  name,
  conditions: [{ field: 'land_use', op: 'is_one_of', values: [name] }],
  modeled: true,
  ...changes,
})

/** Every group has as many sales as its first rule has values, times ten. */
function openGroups(groups: ModelGroup[], changes = {}, others = {}) {
  const project = { settings: { ...settings, groups }, ...changes }
  let saved: ModelGroup[] = groups
  const api = withProject(project, {
    'properties.values': () => ({
      values: [
        { value: 'House', parcels: 1200 },
        { value: 'Condo', parcels: 300 },
      ],
      blank: 0,
    }),
    'properties.map': () => ({ bounds: null, parcelIds: [] }),
    'properties.preview': () => ({
      places: [],
      groups: saved.map(({ id, name, color, conditions: [rule] }) => {
        const sales = rule && 'values' in rule ? rule.values.length * 10 : 0
        return { id, name, color, parcels: sales * 2, improvedSales: sales, vacantSales: 1 }
      }),
      unassigned: { parcels: 7, improvedSales: 0, vacantSales: 0 },
      notValued: 3,
    }),
    ...others,
  })
  open(`/projects/${PROJECT}/groups`)
  const last = () => {
    const [sent] = api.inputs('projects.save').slice(-1) as { settings: ProjectSettings }[]
    saved = sent!.settings.groups
    return saved
  }
  return { ...api, last }
}
const card = (name: string) => within(screen.getByRole('listitem', { name }))
const box = (name: string) =>
  card(name).getByRole<HTMLInputElement>('checkbox', { name: 'Model this group' })
const isSaved = () => waitFor(() => expect(screen.getByRole('status').textContent).toBe('Saved'))

describe('the Model groups step', () => {
  it("doesn't save a new group until its rule has a value", async () => {
    const { inputs, last } = openGroups([])
    fireEvent.click(await screen.findByRole('button', { name: 'Add group' }))
    expect(screen.getByRole('status').textContent).toBe('Not saved. Choose at least one value.')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Confirm' }).disabled).toBe(true)
    fireEvent.click(await card('Group 1').findByRole('checkbox', { name: 'House (1,200)' }))
    await isSaved()
    expect(inputs('projects.save')).toHaveLength(1)
    expect(last()).toMatchObject([
      { id: 'group_1', conditions: [{ field: 'land_use', op: 'is_one_of', values: ['House'] }] },
    ])
  })

  it('marks a group with too few sales, and shows what is in none', async () => {
    openGroups([group('Few')])
    expect(await screen.findByText(/fewer than 15 usable sales/)).toBeDefined()
    expect(screen.getByText(/Parcels: 7\./)).toBeDefined()
    expect(screen.getByText(/whatever their group: 3/)).toBeDefined()
  })

  it('models a new group once it has enough sales, until someone decides', async () => {
    const api = openGroups([])
    // The pretend API counts from what was saved last.
    fireEvent.click(await screen.findByRole('button', { name: 'Add group' }))
    const choose = async (name: RegExp) =>
      fireEvent.click(await card('Group 1').findByRole('checkbox', { name }))
    await choose(/House/)
    await waitFor(() => expect(api.last()).toHaveLength(1))
    await isSaved()
    expect(box('Group 1').checked).toBe(false)
    await choose(/Condo/)
    await waitFor(() => expect(api.last()[0]!.conditions[0]).toMatchObject({ values: ['House', 'Condo'] }))
    await waitFor(() => expect(box('Group 1').checked).toBe(true))
    await isSaved()
    fireEvent.click(box('Group 1'))
    await waitFor(() => expect(api.last()[0]!.modeled).toBe(false))
    await isSaved()
    expect(box('Group 1').checked).toBe(false)
  })

  it('leaves the choice for a saved group alone', async () => {
    const { inputs } = openGroups([group('Few')])
    await screen.findByText(/fewer than 15/)
    expect(box('Few').checked).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(inputs('projects.save')).toEqual([])
  })

  it('says so when the last check counted other parcels', async () => {
    const check = (isCurrent: boolean) => ({
      'sales.check': () => ({
        last: {
          id: PROJECT,
          startedAt: '2026-01-01T00:00:00Z',
          isCurrent,
          groups: { few: { parcels: 21, changed_since_sale: 0 }, same: { parcels: 20, changed_since_sale: 0 } },
          time_index: {},
          evaluate: null,
        },
        job: null,
      }),
    })
    openGroups([group('Few'), group('Same')], {}, check(true))
    expect(await screen.findAllByText(/last sales check put 21 parcels here/)).toHaveLength(1)
    cleanup()
    openGroups([group('Few')], {}, check(false))
    await screen.findByText(/fewer than 15/)
    expect(screen.queryByText(/last sales check/)).toBeNull()
  })

  it('changes the order, and removes groups', async () => {
    const { last } = openGroups([group('A'), group('B'), group('C')])
    await screen.findByRole('listitem', { name: 'C' })
    fireEvent.click(card('C').getByRole('button', { name: 'Move up' }))
    fireEvent.click(card('A').getByRole('button', { name: 'Remove group' }))
    await isSaved()
    expect(last().map(({ name }) => name)).toEqual(['C', 'B'])
    expect(card('C').getByRole<HTMLButtonElement>('button', { name: 'Move up' }).disabled).toBe(true)
  })

  it('replaces the groups with suggested ones only if that is wanted', async () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    const suggested = [group('Houses')]
    const { last } = openGroups([group('A')], {}, { 'properties.suggestions': () => suggested })
    const button = await screen.findByRole('button', { name: 'Suggest groups' })
    fireEvent.click(button)
    expect(screen.getByRole('listitem', { name: 'A' })).toBeDefined()
    confirm.mockReturnValue(true)
    fireEvent.click(button)
    expect(await screen.findByRole('listitem', { name: 'Houses' })).toBeDefined()
    await isSaved()
    expect(last()).toEqual(suggested)
  })

  it('offers what each type of field can be asked', () => {
    const named = (name: string) => fields.find((field) => field.name === name)!
    expect(newCondition(named('is_vacant'))).toEqual({ field: 'is_vacant', op: 'is_one_of', values: [true] })
    const area = newCondition(named('land_area_sq_m'))
    expect(area).toEqual({ field: 'land_area_sq_m', op: 'at_least', value: NaN })
    const atMost = withOp({ ...area, op: 'at_least', value: 5 }, 'at_most')
    expect(atMost).toEqual({ field: 'land_area_sq_m', op: 'at_most', value: 5 })
    expect(withOp(atMost, 'is_blank')).toEqual({ field: 'land_area_sq_m', op: 'is_blank' })
    expect(shownValue(named('land_area_sq_m'), 100, 'imperial')).toBe((1076).toLocaleString())
    expect(shownValue(named('land_area_sq_m'), 100, 'metric')).toBe('100')
  })
})
