import { createHash } from 'crypto'

/** Flat view of shared config: `field`, `field.subKey` or `field#itemId` → value. */
export type KeyMap = Map<string, unknown>
export type HashMap = Record<string, string>

/** Objects merged as one value: splitting them would mix halves of an encrypted blob. */
const ATOMIC_FIELDS = ['vault']

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)
}

function isIdArray(v: unknown): v is { id: string }[] {
  return Array.isArray(v) && !!v.length && v.every(i => isPlainObject(i) && typeof i.id === 'string')
}

/** Each item's key: its id, then `id~2`, `id~3`… for later items sharing it, so duplicates still merge one by one. */
function itemKeys(list: { id: string }[]): string[] {
  const seen = new Map<string, number>()
  return list.map(it => {
    const n = (seen.get(it.id) ?? 0) + 1
    seen.set(it.id, n)
    return n === 1 ? it.id : `${it.id}~${n}`
  })
}

/** Keys stored per operating system, since they only make sense on the OS that set them. */
export function isPlatformKey(key: string, value: unknown): boolean {
  return key === 'hotkeys' || key.startsWith('hotkeys.') || key === 'terminal.font' || key === 'terminal.profile'
    || key === 'ssh.agentPath' || key === 'ssh.agentType'
    || (key.startsWith('profiles#') && (value as any)?.type === 'local')
}

/** Splits into [per-OS keys, shared keys]. */
export function splitPlatform(m: KeyMap): [KeyMap, KeyMap] {
  const platform: KeyMap = new Map()
  const shared: KeyMap = new Map()
  for (const [k, v] of m) (isPlatformKey(k, v) ? platform : shared).set(k, v)
  return [platform, shared]
}

/** `{}` and `[]` carry no settings; Tabby also re-creates them on its own, so they must not count as values. */
function isEmptyContainer(v: unknown): boolean {
  return Array.isArray(v) ? !v.length : isPlainObject(v) && !Object.keys(v).length
}

/** Names of items in an id-array field that share an id. They still merge one by one, but Tabby may mix them up. */
export function sharedIds(list: unknown): string[][] {
  if (!Array.isArray(list)) return []
  const byId = new Map<string, string[]>()
  for (const it of list) {
    if (isPlainObject(it) && typeof it.id === 'string') byId.set(it.id, [...byId.get(it.id) ?? [], String(it.name ?? it.id)])
  }
  return [...byId.values()].filter(names => names.length > 1)
}

/**
 * Values equal to Tabby's defaults are left out: Tabby itself deletes them from the config and writes them back
 * whenever they are read, so their presence says nothing about what the user chose.
 */
export function explode(config: Record<string, any>, fields: string[], defaults: Record<string, any> = {}): KeyMap {
  const out: KeyMap = new Map()
  const isDefault = (v: unknown, d: unknown): boolean => d !== undefined && hashValue(v) === hashValue(d)
  for (const f of fields) {
    const v = config[f]
    if (v === undefined || isEmptyContainer(v) || isDefault(v, defaults[f])) continue
    if (!ATOMIC_FIELDS.includes(f) && isIdArray(v)) {
      itemKeys(v).forEach((key, i) => out.set(`${f}#${key}`, v[i]))
    } else if (!ATOMIC_FIELDS.includes(f) && isPlainObject(v) && Object.keys(v).length) {
      for (const [k, sub] of Object.entries(v)) {
        if (sub !== undefined && !isDefault(sub, defaults[f]?.[k])) out.set(`${f}.${k}`, sub)
      }
    } else {
      out.set(f, v)
    }
  }
  return out
}

/** Writes the merged keys of `fields` into `target`; id-arrays keep the item order of `orderFrom`, in turn. */
export function applyKeys(target: Record<string, any>, merged: KeyMap, fields: string[], ...orderFrom: Record<string, any>[]): void {
  for (const f of fields) {
    const subs: [string, unknown][] = []
    const items = new Map<string, unknown>()
    for (const [k, v] of merged) {
      if (k.startsWith(`${f}.`)) subs.push([k.slice(f.length + 1), v])
      else if (k.startsWith(`${f}#`)) items.set(k.slice(f.length + 1), v)
    }
    if (items.size) {
      const order = new Set<string>()
      for (const src of orderFrom) {
        if (!isIdArray(src[f])) continue
        for (const key of itemKeys(src[f])) {
          if (items.has(key)) order.add(key)
        }
      }
      for (const id of items.keys()) order.add(id)
      target[f] = [...order].map(id => items.get(id))
    } else if (subs.length) {
      target[f] = Object.fromEntries(subs)
    } else if (merged.has(f)) {
      target[f] = merged.get(f)
    } else if (!isEmptyContainer(target[f])) {
      delete target[f]
    }
  }
}

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (isPlainObject(v)) {
    return `{${Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

export function hashValue(v: unknown): string {
  return createHash('sha256').update(stable(v)).digest('hex').slice(0, 32)
}

export function hashAll(m: KeyMap): HashMap {
  const out: HashMap = {}
  for (const [k, v] of m) out[k] = hashValue(v)
  return out
}

/** Keys whose hash differs between `a` and `b`, including keys missing on one side. */
export function diffKeys(a: HashMap, b: HashMap): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => a[k] !== b[k])
}

/** A key as users know it: profile "prod", hotkey copy, terminal.fontSize. */
export function describeKey(key: string, value: unknown): string {
  const [, field, sep, rest] = /^([^.#]+)([.#]?)(.*)$/.exec(key) ?? []
  const name = (value as any)?.name
  if (sep === '#' && field === 'profiles') return `profile “${name ?? rest}”`
  if (sep === '#' && field === 'groups') return `group “${name ?? rest}”`
  if (sep === '.' && field === 'hotkeys') return `hotkey ${rest}`
  return key
}

/** Number of keys whose hash differs between `a` and `b`, counting keys missing on one side. */
export function diffCount(a: HashMap, b: HashMap): number {
  let n = 0
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (a[k] !== b[k]) n++
  }
  return n
}

export interface MergeResult {
  merged: KeyMap
  /** Keys changed on both sides since `base`; the remote value was kept. */
  conflicts: string[]
}

/** Three-way merge per key; a key changed on both sides takes the remote value. A null base means no common ancestor. */
export function merge3(base: HashMap | null, local: KeyMap, remote: KeyMap): MergeResult {
  const lh = hashAll(local)
  const rh = hashAll(remote)
  const merged: KeyMap = new Map()
  const conflicts: string[] = []
  for (const k of new Set([...local.keys(), ...remote.keys()])) {
    const l = lh[k]
    const r = rh[k]
    const b = base?.[k]
    let take: 'local' | 'remote'
    if (l === r || r === b) {
      take = 'local'
    } else if (l === b) {
      take = 'remote'
    } else {
      take = 'remote'
      conflicts.push(k)
    }
    const src = take === 'local' ? local : remote
    if (src.has(k)) merged.set(k, src.get(k))
  }
  return { merged, conflicts }
}
