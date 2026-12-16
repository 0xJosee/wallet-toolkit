import { PORTFOLIO_URL } from '@/config/constants'
import { t } from '@/lib/i18n'
import { ThemeToggle } from './theme-toggle'

const REPO_URL = process.env.NEXT_PUBLIC_REPO_URL

export function Header() {
  return (
    <header className="mx-auto flex w-full max-w-[1080px] flex-col items-start gap-4 px-6 pt-9 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
      <div className="font-mono text-sm font-medium tracking-[0.02em]">
        <a href={PORTFOLIO_URL} className="no-underline">
          0xJosee<span className="text-brand">_</span>
        </a>
        <span className="text-ink-muted">{t('header.tools')}</span>
      </div>

      <nav className="flex items-baseline gap-[22px] font-mono text-[12.5px]">
        {REPO_URL ? (
          <a href={REPO_URL} target="_blank" rel="noreferrer" className="text-ink-muted hover:text-brand no-underline">
            {t('header.repo')}
          </a>
        ) : null}
        {/* Placeholder: settings panel arrives in a later task. */}
        <button type="button" className="text-ink-muted hover:text-brand cursor-pointer transition-colors">
          {t('header.settings')}
        </button>
        <ThemeToggle />
      </nav>
    </header>
  )
}
