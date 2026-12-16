import { z } from 'zod'

const schema = z.object({
  HELIUS_RPC_URL: z.string().url(),
  JUPITER_API_KEY: z.string().min(1),
})

export type ServerEnv = z.infer<typeof schema>

/** Returns null when the server is not configured (routes answer 503). */
export function getServerEnv(): ServerEnv | null {
  const parsed = schema.safeParse({
    HELIUS_RPC_URL: process.env.HELIUS_RPC_URL,
    JUPITER_API_KEY: process.env.JUPITER_API_KEY,
  })
  return parsed.success ? parsed.data : null
}
