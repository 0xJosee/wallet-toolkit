'use client'

import { useId } from 'react'
import { Input } from '@/components/ui/input'
import { t } from '@/lib/i18n'

export const CONFIRM_WORD = 'BURN'

/** Exact, case-sensitive match; only surrounding whitespace is ignored. */
export const isBurnConfirmed = (value: string): boolean => value.trim() === CONFIRM_WORD

export function TypedConfirm({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const id = useId()
  return (
    <div className="border-brand/50 bg-brand-soft space-y-1.5 rounded-md border px-4 py-3">
      <label htmlFor={id} className="text-brand block font-mono text-[12px]">
        {t('preview.typedConfirm')}
      </label>
      <Input
        id={id}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        className="max-w-48"
      />
      <p className="text-ink-muted text-sm">{t('preview.typedHint')}</p>
    </div>
  )
}
