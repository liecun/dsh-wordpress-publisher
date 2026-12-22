/** URL helpers shared by site configuration and adapters. */

export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '')
}

export function assertHttpBaseUrl(baseUrl: string, context: string): string {
  const normalized = normalizeBaseUrl(baseUrl)
  let parsed: URL
  try {
    parsed = new URL(normalized)
  } catch {
    throw new Error(`${context}: "${baseUrl}" is not a valid URL.`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${context}: "${baseUrl}" must use http or https.`)
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error(`${context}: base URL must not contain embedded credentials (userinfo). Use a credential reference instead.`)
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new Error(`${context}: base URL must not contain a query string or fragment.`)
  }
  return normalized
}

export function joinSiteUrl(baseUrl: string, path: string): string {
  if (/^https?:\/\//i.test(path)) {
    throw new Error('Adapter endpoint paths must be relative to the site base URL.')
  }
  const normalizedBase = normalizeBaseUrl(baseUrl)
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return `${normalizedBase}${normalizedPath}`
}

export function appendPathId(template: string, id: string | number): string {
  const encoded = encodeURIComponent(String(id))
  if (template.includes('{id}')) return template.split('{id}').join(encoded)
  return `${template.replace(/\/+$/, '')}/${encoded}`
}
