/** Taken when it's finished, since a date is often wrong halfway through typing it. */
export function DateInput(props: { value: string; onChange: (date: string) => void }) {
  const { value, onChange } = props
  return (
    <input
      key={value}
      type="date"
      required
      defaultValue={value}
      onBlur={({ target }) => {
        if (target.value === '') target.value = value
        else if (target.value !== value) onChange(target.value)
      }}
    />
  )
}
