import { twMerge } from 'tailwind-merge'

export function Checkbox({ className, ...props }: Omit<React.ComponentProps<'input'>, 'type'>) {
  return <input type="checkbox" className={twMerge('accent-brand size-4 cursor-pointer', className)} {...props} />
}
