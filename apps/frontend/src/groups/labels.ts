import type { ProjectSettings } from '@model-runner/contracts'
import type { DatasetField } from '../projects/editor.ts'

export const SQFT_PER_SQM = 10.763910416709722

export function fieldLabel(field: DatasetField, units: ProjectSettings['units']): string {
  if (!field.area) return field.label
  return `${field.label} (${units === 'imperial' ? 'sq ft' : 'sq m'})`
}

/** A value to read, in the project's units. The dataset's areas are in square meters. */
export function shownValue(
  field: DatasetField,
  value: string | number | boolean,
  units: ProjectSettings['units'],
): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'string') return value
  if (!field.area) return String(value)
  const area = units === 'imperial' ? value * SQFT_PER_SQM : value
  return Math.round(area).toLocaleString()
}
