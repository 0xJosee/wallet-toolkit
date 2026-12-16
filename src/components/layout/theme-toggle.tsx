'use client'

import { useSyncExternalStore } from 'react'
import { useTheme } from 'next-themes'
import { t } from '@/lib/i18n'

const noopSubscribe = () => () => {}

/** False while server-rendering and on the hydration pass, true afterwards. */
function useHydrated() {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  )
}

export function ThemeToggle() {
  const { setTheme, resolvedTheme } = useTheme()
  const hydrated = useHydrated()
  const isDark = hydrated && resolvedTheme === 'dark'

  return (
    <button
      type="button"
      onClick={() => setTheme(isDark ? 'light' : 'dark')}
      aria-label={isDark ? t('theme.toLight') : t('theme.toDark')}
      className="text-ink-muted hover:text-brand cursor-pointer font-mono text-[12.5px] transition-colors"
    >
      {isDark ? t('theme.light') : t('theme.dark')}
    </button>
  )
}
