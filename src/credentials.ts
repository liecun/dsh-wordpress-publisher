/**
 * Credential resolution shared by the legacy WordPress mode and all adapters.
 *
 * Secrets are always looked up by reference name (DSH credential store first,
 * process environment second) at call time. They are never read from the site
 * configuration file.
 */

import type { Context } from '@deepseek-ai/cordis'
import { PublisherError } from './errors.js'

interface CredentialsProvider {
  resolve(ref: string): Promise<{ value?: string } | undefined>
}

export interface CredentialResolver {
  resolve(ref: string): Promise<string | undefined>
}

export function createCredentialResolver(ctx: Context): CredentialResolver {
  return {
    async resolve(ref: string): Promise<string | undefined> {
      let provider: CredentialsProvider | undefined
      try {
        provider = ctx.get('credentials') as CredentialsProvider | undefined
      } catch {
        provider = undefined
      }
      if (provider !== undefined && provider !== null) {
        try {
          const hit = await provider.resolve(ref)
          if (typeof hit?.value === 'string' && hit.value.trim() !== '') return hit.value
        } catch {
          // A missing or failing credential store falls back to the process environment.
        }
      }
      const fallback = process.env[ref]
      return typeof fallback === 'string' && fallback.trim() !== '' ? fallback : undefined
    },
  }
}

export async function requireCredential(
  resolver: CredentialResolver,
  ref: string,
  description: string,
): Promise<string> {
  const value = await resolver.resolve(ref)
  if (value === undefined) {
    throw new PublisherError(
      `${description} is not set. Add credential ref "${ref}" to the DSH credential store or the environment.`,
      { category: 'config', code: 'MISSING_CREDENTIAL' },
    )
  }
  return value
}
