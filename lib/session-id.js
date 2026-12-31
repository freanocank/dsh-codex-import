/**
 * Session identity and on-disk log naming shared with dsh-tui's `/migrate`.
 *
 * `dsh-tui migrate codex` derives a deterministic UUIDv5 from the Codex
 * conversation id (`codex:<id>`). Matching that scheme lets both importers
 * address the same DSH session, so neither creates a second copy of a
 * conversation the other already imported. Older releases of this importer
 * used `session-<codex id>`; those ids are still recognized and kept for
 * sessions that were already installed, so existing `/resume` entries do not
 * split into duplicates.
 *
 * @module dsh-codex-import/session-id
 */
import { lstatSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

/** Current DSH session format written by this importer. */
export const SESSION_LOG_VERSION = 4
/** Canonical log filename for {@link SESSION_LOG_VERSION}. */
export const SESSION_LOG_NAME = `session.v${SESSION_LOG_VERSION}.jsonl.zstd`

/** Canonical generation log filename pattern used by DSH persistence. */
const SESSION_LOG_RE = /^session\.v(\d+)\.jsonl\.zstd$/

/**
 * Namespace used by dsh-tui's session migration UUIDv5.
 * Mirrors `src/dsh-adapter/migrate/uuid.ts` in `@deepseek-harness-tui/dsh-tui`.
 */
const MIGRATION_NAMESPACE = Buffer.from([
  159, 29, 58, 114, 108, 85, 76, 142, 176, 47, 109, 105, 103, 114, 97, 116,
])

/** Deterministic UUIDv5 used by dsh-tui migrate. */
export function migrationUuid(name) {
  const hash = createHash('sha1').update(MIGRATION_NAMESPACE).update(String(name), 'utf8').digest()
  hash[6] = (hash[6] & 15) | 80
  hash[8] = (hash[8] & 63) | 128
  const hex = hash.subarray(0, 16).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/** Session id used by `/migrate codex` for one Codex conversation. */
export function migrationSessionIdFor(sourceId) {
  return migrationUuid(`codex:${sourceId}`)
}

/** Session id used by dsh-codex-import releases before migrate compatibility. */
export function legacySessionIdFor(sourceId) {
  return `session-${sourceId}`
}

/** Escape one path segment the way DSH stores session ids. */
export function encodeSegment(raw) {
  if (typeof raw !== 'string' || raw.length === 0) throw new Error('cannot encode an empty path segment')
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  let out = ''
  // Iterate UTF-16 code units, exactly as dsh-session-persistence does. Using
  // `for…of` would combine astral characters and lose the low surrogate (and
  // would not be injective for lone surrogates).
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch
    else out += `~${code.toString(16).toUpperCase().padStart(4, '0')}`
  }
  return out
}

/** Build DSH's human-navigable project directory key for a cwd. */
export function projectKey(cwd) {
  if (typeof cwd !== 'string' || cwd.length === 0) throw new Error('cannot encode an empty project path')
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += `~${code.toString(16).toUpperCase().padStart(4, '0')}`
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`
}

/**
 * List the committed session log generations directly inside one session
 * directory, newest version first.
 *
 * @returns `{name, path, version}[]`
 */
export function sessionLogsIn(dir) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const found = []
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const match = SESSION_LOG_RE.exec(entry.name)
    if (match === null) continue
    const path = join(dir, entry.name)
    try {
      const stat = lstatSync(path)
      if (stat.isSymbolicLink() || !stat.isFile()) continue
    } catch {
      continue
    }
    found.push({ name: entry.name, path, version: Number(match[1]) })
  }
  return found.sort((left, right) => right.version - left.version || right.name.localeCompare(left.name))
}

/** Newest committed session log in one session directory, if any. */
export function latestSessionLog(dir) {
  return sessionLogsIn(dir)[0]
}

/**
 * Choose the DSH session id for one Codex conversation.
 *
 * If this conversation already has a legacy `session-<id>` directory, keep
 * that id so the installed session can be refreshed in place. Otherwise use
 * the same `migrate` UUIDv5 as `dsh-tui migrate codex`, so either importer
 * recognizes a conversation the other already installed.
 */
export function sessionIdForConversation({ sourceId, cwd, liveRoot }) {
  if (typeof liveRoot === 'string' && liveRoot.length > 0
    && typeof cwd === 'string' && cwd.length > 0) {
    const legacy = legacySessionIdFor(sourceId)
    const legacyDir = join(liveRoot, projectKey(cwd), encodeSegment(legacy))
    if (latestSessionLog(legacyDir) !== undefined) return legacy
  }
  return migrationSessionIdFor(sourceId)
}
