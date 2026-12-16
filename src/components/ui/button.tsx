import { twMerge } from 'tailwind-merge'

const VARIANTS = {
  primary: 'bg-ink text-paper hover:bg-brand border-transparent',
  secondary: 'bg-transparent text-ink border-rule hover:border-brand hover:text-brand',
  link: 'border-transparent bg-transparent p-0 text-brand underline underline-offset-3 hover:text-ink',
} as const

export type ButtonProps = React.ComponentProps<'button'> & { variant?: keyof typeof VARIANTS }

export function Button({ variant = 'secondary', className, type = 'button', ...props }: ButtonProps) {
  return (
    <button
      type={type}
      className={twMerge(
        'inline-flex cursor-pointer items-center justify-center gap-2 rounded-md border px-3.5 py-2 font-mono text-[12.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-40',
        VARIANTS[variant],
        className,
      )}
      {...props}
    />
  )
}
