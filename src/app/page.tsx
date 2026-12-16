import { t } from '@/lib/i18n'

export default function Home() {
  return (
    <main className="mx-auto w-full max-w-[1080px] px-6 py-16">
      <h1 className="font-serif text-4xl font-medium tracking-tight">{t('app.title')}</h1>
      <p className="text-ink-muted mt-4 max-w-[60ch] font-serif text-lg">{t('app.tagline')}</p>
    </main>
  )
}
