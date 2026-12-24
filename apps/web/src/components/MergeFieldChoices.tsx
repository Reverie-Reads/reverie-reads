import type { MergeFieldOption, MergeFieldPicks } from '@reverie/core'

export function MergeFieldChoices({
  options,
  picks,
  onPick,
  disabled = false,
}: {
  options: MergeFieldOption[]
  picks?: MergeFieldPicks
  onPick: (key: string, take: boolean) => void
  disabled?: boolean
}) {
  return (
    <ul className="mt-1.5 flex flex-col gap-1" data-testid="merge-field-picker">
      {options.map((o) => (
        <li key={o.key}>
          <label className="flex items-start gap-2 text-[12px]">
            <input
              type="checkbox"
              className="mt-0.5"
              disabled={disabled}
              checked={picks?.[o.key] ?? o.take}
              onChange={(e) => onPick(o.key, e.target.checked)}
            />
            <span className="min-w-0">
              <span className="text-ink">{o.label}</span>{' '}
              {o.kind === 'add' ? (
                /*
                 * `theirs` is empty for the three fields the classification
                 * table carries with no `show` (cover, status, source) — they
                 * are unrenderable, not absent, so the row offers the decision
                 * without quoting a value it cannot display.
                 */
                <span className="text-muted">
                  {o.theirs ? `add “${o.theirs}”` : 'add from incoming record'}
                </span>
              ) : (
                <span className="text-muted">
                  keep yours “{o.mine}” — or take “{o.theirs}”
                </span>
              )}
            </span>
          </label>
        </li>
      ))}
    </ul>
  )
}
