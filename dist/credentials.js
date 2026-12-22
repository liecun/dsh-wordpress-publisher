/**
 * Credential resolution shared by the legacy WordPress mode and all adapters.
 *
 * Secrets are always looked up by reference name (DSH credential store first,
 * process environment second) at call time. They are never read from the site
 * configuration file.
 */
import { PublisherError } from './errors.js';
export function createCredentialResolver(ctx) {
    return {
        async resolve(ref) {
            let provider;
            try {
                provider = ctx.get('credentials');
            }
            catch {
                provider = undefined;
            }
            if (provider !== undefined && provider !== null) {
                try {
                    const hit = await provider.resolve(ref);
                    if (typeof hit?.value === 'string' && hit.value.trim() !== '')
                        return hit.value;
                }
                catch {
                    // A missing or failing credential store falls back to the process environment.
                }
            }
            const fallback = process.env[ref];
            return typeof fallback === 'string' && fallback.trim() !== '' ? fallback : undefined;
        },
    };
}
export async function requireCredential(resolver, ref, description) {
    const value = await resolver.resolve(ref);
    if (value === undefined) {
        throw new PublisherError(`${description} is not set. Add credential ref "${ref}" to the DSH credential store or the environment.`, { category: 'config', code: 'MISSING_CREDENTIAL' });
    }
    return value;
}
