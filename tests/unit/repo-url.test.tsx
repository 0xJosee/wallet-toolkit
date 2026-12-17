// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Header } from '@/components/layout/header'
import * as constants from '@/config/constants'
import { repoUrl } from '@/config/constants'

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

const REPO = 'https://github.com/someone/wallet-toolkit'
const githubLinks = (root: HTMLElement) => [...root.querySelectorAll('a')].filter((a) => /github\.com/i.test(a.href))

describe('repoUrl', () => {
  it('accepts only an https://github.com/ URL with a path', () => {
    expect(repoUrl(REPO)).toBe(REPO)
    expect(repoUrl(` ${REPO} `)).toBe(REPO)
    for (const bad of [
      undefined,
      '',
      'https://github.com/',
      'http://github.com/someone/wallet-toolkit',
      'https://github.com.evil.example/someone/wallet-toolkit',
      'https://gitlab.com/someone/wallet-toolkit',
      'https://evil.example/github.com/someone',
      'https://user:pass@github.com/someone/wallet-toolkit',
      'https://github.com:8443/someone/wallet-toolkit',
      'javascript:alert(1)//https://github.com/x',
      'not a url',
    ]) {
      expect(repoUrl(bad)).toBeNull()
    }
  })
  it('reads NEXT_PUBLIC_REPO_URL by default', () => {
    vi.stubEnv('NEXT_PUBLIC_REPO_URL', REPO)
    expect(repoUrl()).toBe(REPO)
    vi.stubEnv('NEXT_PUBLIC_REPO_URL', '')
    expect(repoUrl()).toBeNull()
  })
  it('is the only source: there is no hard-coded repository constant', () => {
    expect('REPO_URL' in constants).toBe(false)
  })
})

describe('source link', () => {
  it('renders no link to github.com when NEXT_PUBLIC_REPO_URL is unset', () => {
    vi.stubEnv('NEXT_PUBLIC_REPO_URL', '')
    const { container } = render(<Header />)
    expect(githubLinks(container)).toEqual([])
  })
  it('renders no link for a URL that is not on github.com', () => {
    vi.stubEnv('NEXT_PUBLIC_REPO_URL', 'https://github.com.evil.example/x/y')
    const { container } = render(<Header />)
    expect(container.querySelectorAll('a[href*="evil"]')).toHaveLength(0)
  })
  it('links the header to the configured repository', () => {
    vi.stubEnv('NEXT_PUBLIC_REPO_URL', REPO)
    const { container } = render(<Header />)
    expect(githubLinks(container).map((a) => a.href)).toEqual([REPO])
  })
})
