/**
 * Credential resolution shared by the legacy WordPress mode and all adapters.
 *
 * Secrets are always looked up by reference name (DSH credential store first,
 * process environment second) at call time. They are never read from the site
 * configuration file.
 */
import type { Context } from '@deepseek-ai/cordis';
export interface CredentialResolver {
    resolve(ref: string): Promise<string | undefined>;
}
export declare function createCredentialResolver(ctx: Context): CredentialResolver;
export declare function requireCredential(resolver: CredentialResolver, ref: string, description: string): Promise<string>;
