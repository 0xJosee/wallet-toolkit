'use client'

import { Tabs } from '@/components/ui/tabs'
import { t } from '@/lib/i18n'

export type WalletMode = 'connected' | 'many'

const noop = () => {}

export function ModeSwitch({ mode, onModeChange }: { mode: WalletMode; onModeChange: (mode: WalletMode) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Tabs
        label={t('mode.label')}
        value={mode}
        onChange={onModeChange}
        items={[
          { value: 'connected', label: t('mode.connected') },
          { value: 'many', label: t('mode.many') },
        ]}
      />
      <Tabs
        label={t('chain.label')}
        value="solana"
        onChange={noop}
        items={[
          { value: 'solana', label: t('chain.solana') },
          { value: 'evm', label: t('chain.evm'), disabled: true, hint: t('chain.phase2') },
        ]}
      />
    </div>
  )
}
