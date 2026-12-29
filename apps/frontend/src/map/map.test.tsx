import { featureFilter } from '@maplibre/maplibre-gl-style-spec'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { maxBoundsFor, PARCEL_ZOOM, selectionZoom } from './bounds.ts'
import { colorChanges } from './colors.ts'
import { Legend } from './Legend.tsx'
import { parcelLayers, selectedFilter } from './style.ts'

describe('changing colors', () => {
  it('touches only the parcels that changed', () => {
    const from = new Map([['same', 'red'], ['changed', 'red'], ['gone', 'red']])
    const to = new Map([['same', 'red'], ['changed', 'blue'], ['new', 'green']])
    expect(colorChanges(from, to)).toEqual({
      set: [['changed', 'blue'], ['new', 'green']],
      clear: ['gone'],
    })
    expect(colorChanges(to, to)).toEqual({ set: [], clear: [] })
  })
})

describe('the view', () => {
  it('lets a parcel on the edge be centered, and stops at the edge of the world', () => {
    expect(maxBoundsFor([0, 0, 10, 10], [-5, 0, 15, 10])).toEqual([-15, -5, 25, 15])
    expect(maxBoundsFor([-179, -89, 179, 89], [-180, -90, 180, 90])).toEqual([-180, -90, 180, 90])
  })

  it('goes in to a chosen parcel, and never out unless it has to', () => {
    expect(selectionZoom(20, 11)).toBe(PARCEL_ZOOM)
    expect(selectionZoom(20, 18.5)).toBe(18.5)
    expect(selectionZoom(13, 18)).toBe(13)
  })
})

describe('the layers', () => {
  const POINT = 1
  const POLYGON = 3
  /** The layers that draw a feature of this type. */
  function drawnBy(type: 1 | 3, id: string, selected: string | null) {
    return parcelLayers(selected)
      .filter((layer) => {
        const { filter } = layer as { filter?: Parameters<typeof featureFilter>[0] }
        return featureFilter(filter, 'filter').filter({ zoom: 15 }, { type, properties: { id } })
      })
      .map(({ id: name }) => name)
  }

  it('draw outlines and points apart, so a corner of a parcel is never a dot', () => {
    expect(drawnBy(POLYGON, 'a', null)).toEqual(['parcels-fill', 'parcels-line'])
    expect(drawnBy(POINT, 'a', null)).toEqual(['parcels-point'])
  })

  it('mark only the chosen parcel', () => {
    expect(drawnBy(POLYGON, 'a', 'a')).toContain('selected-line')
    expect(drawnBy(POINT, 'a', 'a')).toContain('selected-point')
    expect(drawnBy(POLYGON, 'b', 'a')).not.toContain('selected-line')
    expect(selectedFilter('selected-line', null)).not.toEqual(selectedFilter('selected-line', 'a'))
  })
})

it('has a legend with counts', () => {
  render(<Legend entries={[{ label: 'Houses', color: '#f00', count: 12345 }, { label: 'Unassigned', color: '#999' }]} />)
  const items = screen.getAllByRole('listitem').map((item) => item.textContent)
  expect(items).toEqual([`Houses (${(12345).toLocaleString()})`, 'Unassigned'])
})
