import type { Metadata } from 'next'
import { IBM_Plex_Mono, Newsreader } from 'next/font/google'
import { Header } from '@/components/layout/header'
import { AppProviders } from '@/components/providers/app-providers'
import { t } from '@/lib/i18n'
import './globals.css'

const newsreader = Newsreader({
  subsets: ['latin'],
  axes: ['opsz'],
  style: ['normal', 'italic'],
  variable: '--font-newsreader',
  display: 'swap',
})

const plexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-plex-mono',
  display: 'swap',
})

export const metadata: Metadata = {
  title: t('app.title'),
  description: t('app.tagline'),
}

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${newsreader.variable} ${plexMono.variable} site bg-paper text-ink font-serif antialiased`}>
        <AppProviders>
          <Header />
          {children}
        </AppProviders>
      </body>
    </html>
  )
}
