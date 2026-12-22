/**
 * Error taxonomy for multi-site publishing.
 *
 * Every adapter failure is normalized to one PublisherError with a stable
 * category and a retryable flag. Callers (tools and scheduled jobs) can decide
 * whether to surface, retry or fix configuration without parsing messages.
 */

export const PUBLISHER_ERROR_CATEGORIES = [
  'config',
  'auth',
  'validation',
  'not_found',
  'conflict',
  'rate_limit',
  'timeout',
  'network',
  'server',
  'unsupported',
  'cancelled',
  'invalid_response',
  'internal',
  'unknown',
] as const

export type PublisherErrorCategory = (typeof PUBLISHER_ERROR_CATEGORIES)[number]

export interface PublisherErrorOptions {
  category?: PublisherErrorCategory
  retryable?: boolean
  httpStatus?: number
  code?: string
  adapter?: string
  siteId?: string
  cause?: unknown
}

const RETRYABLE_CATEGORIES: ReadonlySet<PublisherErrorCategory> = new Set([
  'rate_limit',
  'timeout',
  'network',
  'server',
])

export function isRetryableCategory(category: PublisherErrorCategory): boolean {
  return RETRYABLE_CATEGORIES.has(category)
}

/** Map an HTTP status to the shared category. 308 is deliberately not retried here. */
export function classifyHttpStatus(status: number): {
  category: PublisherErrorCategory
  retryable: boolean
} {
  if (status === 401 || status === 403) return { category: 'auth', retryable: false }
  if (status === 404) return { category: 'not_found', retryable: false }
  if (status === 409) return { category: 'conflict', retryable: false }
  if (status === 408) return { category: 'timeout', retryable: true }
  if (status === 429) return { category: 'rate_limit', retryable: true }
  if (status === 400 || status === 405 || status === 413 || status === 415 || status === 422) {
    return { category: 'validation', retryable: false }
  }
  if (status >= 500) return { category: 'server', retryable: true }
  return { category: 'unknown', retryable: false }
}

export class PublisherError extends Error {
  category: PublisherErrorCategory
  retryable: boolean
  httpStatus?: number
  code?: string
  adapter?: string
  siteId?: string

  constructor(message: string, options: PublisherErrorOptions = {}) {
    super(message)
    this.name = 'PublisherError'
    this.category = options.category ?? 'unknown'
    this.retryable = options.retryable ?? isRetryableCategory(this.category)
    if (options.httpStatus !== undefined) this.httpStatus = options.httpStatus
    if (options.code !== undefined) this.code = options.code
    if (options.adapter !== undefined) this.adapter = options.adapter
    if (options.siteId !== undefined) this.siteId = options.siteId
    if (options.cause !== undefined) this.cause = options.cause
  }
}

/** Convert any thrown value into the shared error type. */
export function toPublisherError(error: unknown): PublisherError {
  if (error instanceof PublisherError) return error
  if (error instanceof Error) {
    if (error.name === 'AbortError') {
      return new PublisherError(error.message === '' ? 'Request cancelled.' : error.message, {
        category: 'cancelled',
        retryable: false,
        cause: error,
      })
    }
    return new PublisherError(error.message === '' ? error.name : error.message, {
      category: 'unknown',
      retryable: false,
      cause: error,
    })
  }
  return new PublisherError(String(error), { category: 'unknown', retryable: false })
}

const contextAttached = new WeakSet<PublisherError>()

/**
 * Attach site context once and expose the classification in the message.
 * Tool errors only carry a message, so the category and site are appended
 * there as well as kept as machine-readable properties. A WeakSet keeps
 * nested wrappers from appending the same tags twice.
 */
export function attachErrorContext(
  input: unknown,
  context: { siteId?: string; adapter?: string },
): PublisherError {
  const error = toPublisherError(input)
  if (contextAttached.has(error)) return error
  if (error.siteId === undefined && context.siteId !== undefined) error.siteId = context.siteId
  if (error.adapter === undefined && context.adapter !== undefined) error.adapter = context.adapter
  const tags = [
    error.category,
    error.siteId === undefined ? undefined : `site=${error.siteId}`,
    error.adapter === undefined ? undefined : `adapter=${error.adapter}`,
  ].filter((tag): tag is string => tag !== undefined)
  error.message = `${error.message} [${tags.join(', ')}]`
  contextAttached.add(error)
  return error
}

export function isPublisherError(value: unknown): value is PublisherError {
  return value instanceof PublisherError
}
