import { en } from './en'

export { en }

/** Looks up a UI string; `{name}` placeholders are filled from `vars`. */
export function t(key: keyof typeof en, vars?: Record<string, string | number>): string {
  const s: string = en[key]
  return vars ? s.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m)) : s
}
