'use client'

import { useEffect, useId, useRef } from 'react'
import { twMerge } from 'tailwind-merge'
import { t } from '@/lib/i18n'

/** Modal built on the native <dialog>: focus trapping, Escape and the top layer come from the browser. */
export function Dialog({
  open,
  onClose,
  title,
  children,
  className,
}: {
  open: boolean
  onClose: () => void
  title: string
  children: React.ReactNode
  className?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()

  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (open && !el.open) el.showModal()
    if (!open && el.open) el.close()
  }, [open])

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      className={twMerge(
        'bg-paper text-ink border-rule backdrop:bg-ink/40 m-auto w-[min(560px,calc(100vw-2rem))] rounded-lg border p-0 text-left font-serif text-base',
        className,
      )}
    >
      {open ? (
        <div className="p-6">
          <div className="mb-5 flex items-baseline justify-between gap-4">
            <h2 id={titleId} className="font-serif text-2xl font-medium tracking-tight">
              {title}
            </h2>
            <button
              type="button"
              onClick={onClose}
              className="text-ink-muted hover:text-brand cursor-pointer font-mono text-[12.5px]"
            >
              {t('dialog.close')}
            </button>
          </div>
          {children}
        </div>
      ) : null}
    </dialog>
  )
}
