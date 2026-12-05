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

/** Arrays without ids that merge item by item, keyed the way Tabby itself looks entries up. */
const SET_ARRAYS: Record<string, (item: any) => string> = {
  'ssh.knownHosts': h => `${h?.host}:${h?.port}:${h?.type}`,
  'terminal.customColorSchemes': s => String(s?.name),
  commandBlacklist: String,
  providerBlacklist: String,
}

/** Each item's key: its id (or set key), then `key~2`, `key~3`… for later items sharing it, so duplicates still merge one by one. */
function itemKeys(list: any[], keyOf: (item: any) => string = it => it.id): string[] {
  const seen = new Map<string, number>()
  return list.map(it => {
    const key = keyOf(it)
    const n = (seen.get(key) ?? 0) + 1
    seen.set(key, n)
    return n === 1 ? key : `${key}~${n}`
  })
}

/** Item keys of `list` at `path`, or none when it is not an array merged item by item. */
function listKeys(path: string, list: unknown): string[] {
  if (!Array.isArray(list)) return []
  if (SET_ARRAYS[path]) return itemKeys(list, SET_ARRAYS[path])
  return isIdArray(list) ? itemKeys(list) : []
}

/** `list` with `own`'s device-only items back right after the item that preceded them in `own`. */
function keepPlaces(f: string, list: unknown[], own: unknown): unknown[] {
  if (!Array.isArray(own)) return list
  const ownKeys = listKeys(f, own)
  const pinned = new Set(ownKeys.filter((_, i) => isDeviceOnlyItem(f, own[i])))
  if (!pinned.size) return list
  const listed = listKeys(f, list)
  const out = list.filter((_, i) => !pinned.has(listed[i]))
  const outKeys = listed.filter(key => !pinned.has(key))
  let at = 0
  ownKeys.forEach((key, i) => {
    if (pinned.has(key)) {
      out.splice(at, 0, own[i]); outKeys.splice(at, 0, key); at++
    } else if (outKeys.includes(key)) {
      at = outKeys.indexOf(key) + 1
    }
  })
  return out
}

/** `items` in the order the `sources` list them, then any others. */
function ordered(path: string, items: Map<string, unknown>, sources: unknown[]): unknown[] {
  const order = new Set<string>()
  for (const src of sources) for (const key of listKeys(path, src)) if (items.has(key)) order.add(key)
  for (const key of items.keys()) order.add(key)
  return [...order].map(key => items.get(key))
}

/** Sub-keys that name something on this machine only (a display, a screen, an install path, the default profile, local shell or serial defaults); they never roam. */
export const DEVICE_ONLY_KEYS = ['ssh.x11Display', 'ssh.winSCPPath', 'appearance.dockScreen', 'terminal.profile', 'profileDefaults.local', 'profileDefaults.serial']

/** Profile providers whose group defaults stay on each device, like their global defaults. */
const DEVICE_ONLY_GROUP_DEFAULTS = ['local', 'serial']

/** Tabs a saved layout can reopen on any machine: connections, not local shells or serial ports. */
const ROAMING_TABS = ['app:ssh-tab', 'app:telnet-tab']

function roamingLayout(token: any): boolean {
  if (!isPlainObject(token)) return true
  if (token.type === 'app:split-tab') return (Array.isArray(token.children) ? token.children : []).every(roamingLayout)
  return ROAMING_TABS.includes(token.type as string)
}

/** Items that only work on the machine that saved them: local shells, serial profiles, and saved layouts holding a local or serial tab. */
function isDeviceOnlyItem(f: string, item: any): boolean {
  if (f !== 'profiles' || !isPlainObject(item)) return false
  return item.type === 'local' || item.type === 'serial' || (item.type === 'split-layout' && !roamingLayout((item.options as any)?.recoveryToken))
}

/** This device's own profiles in a group another device deleted go to Ungrouped, as Tabby's own group deletion does. */
export function ungroupDeviceOnly(before: Record<string, any>, after: Record<string, any>): void {
  if (!Array.isArray(after.profiles)) return
  const ids = (c: Record<string, any>): string[] => (Array.isArray(c.groups) ? c.groups : []).map((g: any) => g?.id)
  const kept = new Set(ids(after))
  const lost = new Set(ids(before).filter(id => !kept.has(id)))
  after.profiles = after.profiles.map((p: any) => {
    if (!isDeviceOnlyItem('profiles', p) || !lost.has(p.group)) return p
    const ungrouped = { ...p }
    delete ungrouped.group
    return ungrouped
  })
}

/** `item` without the parts that stay on each device. */
function sharedItem(f: string, item: any): any {
  if (f !== 'groups' || !isPlainObject(item?.defaults) || !DEVICE_ONLY_GROUP_DEFAULTS.some(k => k in item.defaults)) return item
  const defaults = Object.fromEntries(Object.entries(item.defaults).filter(([k]) => !DEVICE_ONLY_GROUP_DEFAULTS.includes(k)))
  if (Object.keys(defaults).length) return { ...item, defaults }
  // Tabby creates `defaults` on the first provider default saved; a group with only device-only ones reads as one without.
  const rest = { ...item }
  delete rest.defaults
  return rest
}

/** `base` with hashes an older version took over whole groups rewritten to the shared part, when they match `sources`' copy. */
export function sharedGroupBase(base: HashMap, ...sources: Record<string, any>[]): HashMap {
  const out = { ...base }
  for (const src of sources) {
    for (const g of Array.isArray(src?.groups) ? src.groups : []) {
      const key = `groups#${g?.id}`
      const shared = sharedItem('groups', g)
      if (shared !== g && out[key] === hashValue(g)) out[key] = hashValue(shared)
    }
  }
  return out
}

/** `item` from the cloud or a merge, with the device-only parts `own` (this target's copy) holds put back. */
function withOwnParts(f: string, item: any, own: any): any {
  if (f !== 'groups' || !isPlainObject(own?.defaults)) return item
  const kept = Object.entries(own.defaults).filter(([k]) => DEVICE_ONLY_GROUP_DEFAULTS.includes(k))
  return kept.length ? { ...item, defaults: { ...item.defaults, ...Object.fromEntries(kept) } } : item
}

/** Keys stored per operating system, since they only make sense on the OS that set them. */
export function isPlatformKey(key: string): boolean {
  return key === 'hotkeys' || key.startsWith('hotkeys.') || key === 'terminal.font' || key === 'ssh.agentPath' || key === 'ssh.agentType'
}

/** Splits into [per-OS keys, shared keys]. */
export function splitPlatform(m: KeyMap): [KeyMap, KeyMap] {
  const platform: KeyMap = new Map()
  const shared: KeyMap = new Map()
  for (const [k, v] of m) (isPlatformKey(k) ? platform : shared).set(k, v)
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

/** Tabby's `Platform` values for the desktop app; `Web` defaults never apply to a device that roams. */
const DESKTOP_PLATFORMS = ['macOS', 'Windows', 'Linux']

/**
 * Shared keys whose Tabby default differs between OSes, from each ConfigProvider's `platformDefaults`. Leaving one
 * out would read as a different value on each OS, so these always roam with the value in effect.
 */
export function osDependentKeys(platformDefaults: Record<string, any>[]): Set<string> {
  const keys = new Set<string>()
  for (const byPlatform of platformDefaults) {
    for (const [platform, defaults] of Object.entries(byPlatform ?? {})) {
      if (!DESKTOP_PLATFORMS.includes(platform)) continue
      for (const [f, v] of Object.entries(defaults ?? {})) {
        const subs = !ATOMIC_FIELDS.includes(f) && isPlainObject(v) ? Object.keys(v).map(k => `${f}.${k}`) : [f]
        for (const key of subs) if (!isPlatformKey(key) && !DEVICE_ONLY_KEYS.includes(key)) keys.add(key)
      }
    }
  }
  return keys
}

/** `value` as Tabby's own cleanup stores it: leaves equal to `defaults` dropped, objects left empty by that omitted. */
export function stripDefaults(value: unknown, defaults: unknown): unknown {
  if (!isPlainObject(value) || !isPlainObject(defaults)) return value
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) {
    const d = defaults[k]
    if (v === undefined || (d !== undefined && hashValue(v) === hashValue(d))) continue
    const stripped = stripDefaults(v, d)
    if (isPlainObject(d) && isEmptyContainer(stripped)) continue
    out[k] = stripped
  }
  return out
}

/** This device's own config with each `keep` key it leaves out filled in from Tabby's default here. */
export function withEffective(config: Record<string, any>, defaults: Record<string, any>, keep: ReadonlySet<string>): Record<string, any> {
  const out = { ...config }
  for (const key of keep) {
    const dot = key.indexOf('.')
    if (dot < 0) {
      if (out[key] === undefined && defaults[key] !== undefined) out[key] = defaults[key]
      continue
    }
    const [f, k] = [key.slice(0, dot), key.slice(dot + 1)]
    const d = defaults[f]?.[k]
    if (d === undefined || (out[f] !== undefined && !isPlainObject(out[f])) || out[f]?.[k] !== undefined) continue
    out[f] = { ...out[f], [k]: d }
  }
  return out
}

/**
 * Values equal to Tabby's defaults are left out: Tabby itself deletes them from the config and writes them back
 * whenever they are read, so their presence says nothing about what the user chose. `keep` keys are never left out.
 */
export function explode(config: Record<string, any>, fields: string[], defaults: Record<string, any> = {}, keep: ReadonlySet<string> = new Set()): KeyMap {
  const out: KeyMap = new Map()
  const isDefault = (v: unknown, d: unknown): boolean => d !== undefined && hashValue(v) === hashValue(d)
  const keepsUnder = (f: string): boolean => [...keep].some(k => k === f || k.startsWith(`${f}.`))
  for (const f of fields) {
    const v = config[f]
    // Tabby reads a `__nonStructural` field whole: a stored one is never merged with its default, so no part of it is default.
    const whole = isPlainObject(defaults[f]) && !!defaults[f].__nonStructural
    const fieldDefault = whole ? Object.fromEntries(Object.entries(defaults[f]).filter(([k]) => k !== '__nonStructural')) : defaults[f]
    if (v === undefined || isEmptyContainer(v) || (!keepsUnder(f) && isDefault(v, fieldDefault))) continue
    if (!ATOMIC_FIELDS.includes(f) && (isIdArray(v) || (SET_ARRAYS[f] && Array.isArray(v)))) {
      listKeys(f, v).forEach((key, i) => { if (!isDeviceOnlyItem(f, v[i])) out.set(`${f}#${key}`, sharedItem(f, v[i])) })
    } else if (!ATOMIC_FIELDS.includes(f) && isPlainObject(v) && Object.keys(v).length) {
      for (const [k, sub] of Object.entries(v)) {
        if (sub === undefined || DEVICE_ONLY_KEYS.includes(`${f}.${k}`)) continue
        if (SET_ARRAYS[`${f}.${k}`] && Array.isArray(sub)) {
          listKeys(`${f}.${k}`, sub).forEach((key, i) => out.set(`${f}.${k}#${key}`, sub[i]))
        } else if (keep.has(`${f}.${k}`) || whole || !isDefault(sub, defaults[f]?.[k])) {
          out.set(`${f}.${k}`, sub)
        }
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
    const own = new Map(listKeys(f, target[f]).map((key, i) => [key, target[f][i]]))
    for (const [k, v] of merged) {
      if (k.startsWith(`${f}.`)) subs.push([k.slice(f.length + 1), v])
      else if (k.startsWith(`${f}#`)) items.set(k.slice(f.length + 1), withOwnParts(f, v, own.get(k.slice(f.length + 1))))
    }
    // This target's device-only items (its serial profiles, local layouts) stay where they are.
    for (const [key, item] of own) if (isDeviceOnlyItem(f, item) && !items.has(key)) items.set(key, item)
    if (items.size) {
      target[f] = keepPlaces(f, ordered(f, items, orderFrom.map(src => src[f])), target[f])
    } else if (subs.length) {
      // `knownHosts#h:22:ssh-ed25519` and the like gather back into their list.
      const lists = new Map<string, Map<string, unknown>>()
      const plain: [string, unknown][] = []
      for (const [k, v] of subs) {
        const hash = k.indexOf('#')
        const name = hash > 0 ? k.slice(0, hash) : ''
        if (name && SET_ARRAYS[`${f}.${name}`]) {
          if (!lists.has(name)) lists.set(name, new Map())
          lists.get(name)!.set(k.slice(hash + 1), v)
        } else {
          plain.push([k, v])
        }
      }
      const rebuilt = Object.fromEntries(plain)
      for (const [name, items] of lists) rebuilt[name] = ordered(`${f}.${name}`, items, orderFrom.map(src => src[f]?.[name]))
      target[f] = { ...deviceOnly(target[f], f), ...rebuilt }
    } else if (merged.has(f)) {
      target[f] = merged.get(f)
    } else if (Object.keys(deviceOnly(target[f], f)).length) {
      target[f] = deviceOnly(target[f], f)
    } else if (!isEmptyContainer(target[f])) {
      delete target[f]
    }
  }
}

/** The device-only sub-keys `value` holds, which a rebuilt field keeps. */
function deviceOnly(value: unknown, f: string): Record<string, unknown> {
  if (!isPlainObject(value)) return {}
  return Object.fromEntries(Object.entries(value).filter(([k]) => DEVICE_ONLY_KEYS.includes(`${f}.${k}`)))
}

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (isPlainObject(v)) {
    return `{${Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

/** Hashes of values that are stored as they are but compared in another form. */
const hashForms = new WeakMap<object, string>()

/** `value` stays as it is when stored or sent, but compares (hashes) as `form`. */
export function compareAs(value: object, form: unknown): void {
  hashForms.set(value, hashValue(form))
}

export function hashValue(v: unknown): string {
  if (v && typeof v === 'object' && hashForms.has(v)) return hashForms.get(v)!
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
  if (sep === '.' && rest.startsWith('knownHosts#')) return `known host ${rest.slice('knownHosts#'.length)}`
  if (sep === '.' && rest.startsWith('customColorSchemes#')) return `color scheme “${name ?? rest.slice('customColorSchemes#'.length)}”`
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
