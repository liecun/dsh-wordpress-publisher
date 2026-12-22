/**
 * Local idempotency ledger.
 *
 * WordPress has no native idempotency key for post creation, so the runtime
 * keeps a small DSH-private ledger of successful creates. The ledger stores
 * references and results, never article bodies or credentials. It is written
 * with a temp-file + rename so a crash cannot leave a partially written JSON
 * document behind.
 */

import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { ArticleId } from './article.js'
import { PublisherError } from './errors.js'

export type IdempotencyKind = 'publish' | 'auto'

export interface IdempotencyRecord {
  siteId: string
  key: string
  kind: IdempotencyKind
  adapter: string
  articleId: ArticleId
  status: string
  title: string
  link?: string
  editLink?: string
  createdAt: string
  /** Full AutoPublishResult for exact replay of the automatic tool. */
  result?: unknown
}

export interface IdempotencyStore {
  get(siteId: string, key: string): IdempotencyRecord | undefined
  set(record: IdempotencyRecord): void
  delete(siteId: string, key: string): void
}

export class MemoryIdempotencyStore implements IdempotencyStore {
  private readonly records = new Map<string, IdempotencyRecord>()

  private mapKey(siteId: string, key: string): string {
    return `${siteId}\u0000${key}`
  }

  get(siteId: string, key: string): IdempotencyRecord | undefined {
    const record = this.records.get(this.mapKey(siteId, key))
    return record === undefined ? undefined : { ...record }
  }

  set(record: IdempotencyRecord): void {
    this.records.set(this.mapKey(record.siteId, record.key), { ...record })
  }

  delete(siteId: string, key: string): void {
    this.records.delete(this.mapKey(siteId, key))
  }
}

interface StoreFile {
  version: 1
  records: IdempotencyRecord[]
}

const LOCK_RETRY_MS = 15
const LOCK_TIMEOUT_MS = 5_000
const LOCK_STALE_MS = 30_000
const sleepCell = new Int32Array(new SharedArrayBuffer(4))

function sleepSync(ms: number): void {
  Atomics.wait(sleepCell, 0, 0, ms)
}

function isRecord(value: unknown): value is IdempotencyRecord {
  if (value === null || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return typeof record.siteId === 'string'
    && typeof record.key === 'string'
    && typeof record.adapter === 'string'
    && typeof record.createdAt === 'string'
    && (typeof record.articleId === 'string' || typeof record.articleId === 'number')
    && typeof record.status === 'string'
    && typeof record.title === 'string'
    && (record.kind === 'publish' || record.kind === 'auto')
}

export class FileIdempotencyStore implements IdempotencyStore {
  readonly file: string
  private readonly maxRecords: number

  constructor(file: string, options: { maxRecords?: number } = {}) {
    if (file.trim() === '') throw new PublisherError('Idempotency file path must not be empty.', { category: 'config' })
    this.file = file
    this.maxRecords = options.maxRecords ?? 1000
    if (!Number.isSafeInteger(this.maxRecords) || this.maxRecords < 1) {
      throw new PublisherError('idempotency.maxRecords must be a positive integer.', { category: 'config' })
    }
  }

  private read(): StoreFile {
    if (!existsSync(this.file)) return { version: 1, records: [] }
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.file, 'utf8'))
    } catch (error) {
      throw new PublisherError(
        `Idempotency store is not valid JSON: ${this.file}. Move or delete the file to start a new ledger.`,
        { category: 'internal', code: 'IDEMPOTENCY_STORE_CORRUPT', cause: error },
      )
    }
    if (parsed === null || typeof parsed !== 'object' || (parsed as { version?: unknown }).version !== 1) {
      throw new PublisherError(
        `Idempotency store has an unsupported format: ${this.file}. Move or delete the file to start a new ledger.`,
        { category: 'internal', code: 'IDEMPOTENCY_STORE_CORRUPT' },
      )
    }
    const records = (parsed as { records?: unknown }).records
    if (!Array.isArray(records) || !records.every(isRecord)) {
      throw new PublisherError(
        `Idempotency store contains malformed records: ${this.file}. Move or delete the file to start a new ledger.`,
        { category: 'internal', code: 'IDEMPOTENCY_STORE_CORRUPT' },
      )
    }
    return { version: 1, records }
  }

  private write(records: IdempotencyRecord[]): void {
    const directory = dirname(this.file)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const ordered = [...records].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    const kept = ordered.slice(Math.max(0, ordered.length - this.maxRecords))
    const temporary = `${this.file}.${process.pid}.${Date.now()}.tmp`
    try {
      writeFileSync(temporary, `${JSON.stringify({ version: 1, records: kept }, null, 2)}\n`, { mode: 0o600 })
      renameSync(temporary, this.file)
    } catch (error) {
      try {
        if (existsSync(temporary)) rmSync(temporary, { force: true })
      } catch {
        // Best-effort cleanup only; the original error is the useful one.
      }
      throw new PublisherError(
        `Could not write idempotency store ${this.file}: ${error instanceof Error ? error.message : String(error)}`,
        { category: 'internal', code: 'IDEMPOTENCY_STORE_WRITE_FAILED', cause: error },
      )
    }
  }

  /**
   * Serialize read-modify-write operations across DSH processes so two
   * different keys cannot overwrite each other's receipt. This does not make
   * the remote create itself atomic; see the documented multi-process note.
   */
  private withWriteLock<T>(operation: () => T): T {
    const lockPath = `${this.file}.lock`
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    const startedAt = Date.now()
    let descriptor: number | undefined
    while (descriptor === undefined) {
      try {
        descriptor = openSync(lockPath, 'wx', 0o600)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'EEXIST') {
          throw new PublisherError(
            `Could not lock idempotency store ${this.file}: ${error instanceof Error ? error.message : String(error)}`,
            { category: 'internal', code: 'IDEMPOTENCY_STORE_LOCK_FAILED', cause: error },
          )
        }
        try {
          if (Date.now() - statSync(lockPath).mtimeMs > LOCK_STALE_MS) {
            rmSync(lockPath, { force: true })
            continue
          }
        } catch {
          // The lock disappeared or cannot be stat'ed; retry normally.
        }
        if (Date.now() - startedAt > LOCK_TIMEOUT_MS) {
          throw new PublisherError(
            `Idempotency store is busy: ${this.file}. If no publisher is running, remove ${lockPath} and retry.`,
            { category: 'internal', code: 'IDEMPOTENCY_STORE_BUSY' },
          )
        }
        sleepSync(LOCK_RETRY_MS)
      }
    }
    try {
      return operation()
    } finally {
      try {
        closeSync(descriptor)
      } catch {
        // The lock file is still removed below; the descriptor error is not actionable.
      }
      try {
        unlinkSync(lockPath)
      } catch {
        // Best-effort release; a stale lock is reclaimed after LOCK_STALE_MS.
      }
    }
  }

  get(siteId: string, key: string): IdempotencyRecord | undefined {
    const record = this.read().records.find((entry) => entry.siteId === siteId && entry.key === key)
    return record === undefined ? undefined : { ...record }
  }

  set(record: IdempotencyRecord): void {
    this.withWriteLock(() => {
      const records = this.read().records.filter((entry) => !(entry.siteId === record.siteId && entry.key === record.key))
      records.push({ ...record })
      this.write(records)
    })
  }

  delete(siteId: string, key: string): void {
    this.withWriteLock(() => {
      const { records } = this.read()
      const kept = records.filter((entry) => !(entry.siteId === siteId && entry.key === key))
      if (kept.length !== records.length) this.write(kept)
    })
  }
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => [key, canonicalize(entry)])
    return Object.fromEntries(entries)
  }
  return value
}

/** Stable identity for an article create operation. Updates are never deduped. */
export function deriveIdempotencyKey(
  siteId: string,
  kind: IdempotencyKind,
  parts: Record<string, unknown>,
): string {
  const digest = createHash('sha256')
    .update(JSON.stringify(canonicalize({ siteId, kind, ...parts })))
    .digest('hex')
  return `dsh-${kind}-${digest}`
}
