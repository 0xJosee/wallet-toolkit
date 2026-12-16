import { describe, expect, it } from 'vitest'
import { en, t } from '@/lib/i18n'

describe('i18n', () => {
  it('never mentions seed or recovery phrases', () => {
    for (const v of Object.values(en)) expect(v).not.toMatch(/seed phrase|recovery phrase/i)
  })
  it('resolves keys', () => {
    expect(t('app.title')).toBe('Wallet Toolkit')
  })
})
