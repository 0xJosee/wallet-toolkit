import { twMerge } from 'tailwind-merge'

const TONES = {
  muted: 'border-rule text-ink-muted',
  brand: 'border-brand/40 bg-brand-soft text-brand',
} as const

export function Badge({
  tone = 'muted',
  className,
  ...props
}: React.ComponentProps<'span'> & { tone?: keyof typeof TONES }) {
  return (
    <span
      className={twMerge('inline-flex items-center rounded-sm border px-1.5 py-px font-mono text-[11px]', TONES[tone], className)}
      {...props}
    />
  )
}
