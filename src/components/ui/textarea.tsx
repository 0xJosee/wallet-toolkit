import { twMerge } from 'tailwind-merge'
import { fieldClass } from './input'

export function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return <textarea className={twMerge(fieldClass, 'min-h-28 resize-y leading-relaxed', className)} {...props} />
}
