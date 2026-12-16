import { twMerge } from 'tailwind-merge'

export const fieldClass =
  'w-full rounded-md border border-rule bg-transparent px-3 py-2 font-mono text-[13px] text-ink outline-none transition-colors placeholder:text-ink-faint focus:border-brand aria-invalid:border-brand disabled:opacity-50'

export function Input({ className, ...props }: React.ComponentProps<'input'>) {
  return <input className={twMerge(fieldClass, className)} {...props} />
}
