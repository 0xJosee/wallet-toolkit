import { twMerge } from 'tailwind-merge'

export interface TabItem<T extends string> {
  value: T
  label: string
  disabled?: boolean
  /** Small caption after the label, e.g. why the tab is disabled. */
  hint?: string
}

export function Tabs<T extends string>({
  label,
  value,
  items,
  onChange,
  className,
}: {
  label: string
  value: T
  items: TabItem<T>[]
  onChange: (value: T) => void
  className?: string
}) {
  return (
    <div role="tablist" aria-label={label} className={twMerge('inline-flex rounded-md border border-rule p-0.5', className)}>
      {items.map((item) => {
        const selected = item.value === value
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={selected}
            disabled={item.disabled}
            onClick={() => onChange(item.value)}
            className={twMerge(
              'cursor-pointer rounded-[5px] px-3 py-1.5 font-mono text-[12.5px] transition-colors disabled:cursor-not-allowed',
              selected ? 'bg-ink text-paper' : 'text-ink-muted hover:text-brand disabled:hover:text-ink-muted',
            )}
          >
            {item.label}
            {item.hint ? <span className="text-ink-faint ml-1.5 text-[11px]">{item.hint}</span> : null}
          </button>
        )
      })}
    </div>
  )
}
