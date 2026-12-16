// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MultiPanel } from '@/components/wallets/multi-panel'
import { VaultControls } from '@/components/wallets/vault-controls'
import { en } from '@/lib/i18n'
import { useWallets } from '@/state/wallets'

const initial = useWallets.getState()
afterEach(() => {
  cleanup()
  useWallets.setState(initial, true)
})

const NO_ASSIST = {
  'data-gramm': 'false',
  'data-gramm_editor': 'false',
  'data-enable-grammarly': 'false',
  spellcheck: 'false',
  autocomplete: 'off',
  autocorrect: 'off',
  autocapitalize: 'off',
}

describe('fields that take keys, addresses or the vault password', () => {
  it('turn off spellcheck, autofill, autocorrect and grammar extensions', () => {
    const { container } = render(<MultiPanel scans={new Map()} errors={new Map()} />)
    const fields = [...container.querySelectorAll('textarea'), ...container.querySelectorAll('input[type="password"]')]
    expect(fields).toHaveLength(3)
    for (const field of fields) {
      for (const [name, value] of Object.entries(NO_ASSIST)) expect([field.id, name, field.getAttribute(name)]).toEqual([field.id, name, value])
    }
  })
})

describe('Forget', () => {
  it('asks for a second click inline before removing the saved keys', async () => {
    const forgetDevice = vi.fn(async () => {})
    useWallets.setState({ forgetDevice })
    const confirm = vi.spyOn(window, 'confirm')
    render(<VaultControls />)

    fireEvent.click(screen.getByRole('button', { name: en['vault.forget'] }))
    expect(forgetDevice).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
    const again = screen.getByRole('button', { name: en['vault.forgetConfirm'] })

    await act(async () => fireEvent.click(again))
    expect(forgetDevice).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('status').textContent).toBe(en['vault.forgotten'])
    expect(screen.getByRole('button', { name: en['vault.forget'] })).toBeTruthy()
  })

  it('drops the pending confirmation when another vault action runs', async () => {
    const forgetDevice = vi.fn(async () => {})
    const unlockFromDevice = vi.fn(async () => 0)
    useWallets.setState({ forgetDevice, unlockFromDevice })
    render(<VaultControls />)

    fireEvent.click(screen.getByRole('button', { name: en['vault.forget'] }))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: en['vault.unlock'] })))
    fireEvent.click(screen.getByRole('button', { name: en['vault.forget'] }))
    expect(forgetDevice).not.toHaveBeenCalled()
  })
})
