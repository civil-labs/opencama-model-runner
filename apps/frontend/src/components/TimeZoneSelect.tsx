const zones = [...new Set(['UTC', ...Intl.supportedValuesOf('timeZone')])]

export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

export function TimeZoneSelect(props: { value: string; onChange: (timeZone: string) => void }) {
  const { value, onChange } = props
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      {/* Browsers don't all list the same names. */}
      {!zones.includes(value) && <option>{value}</option>}
      {zones.map((zone) => (
        <option key={zone}>{zone}</option>
      ))}
    </select>
  )
}
