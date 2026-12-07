import { randomBytes } from 'crypto'
import { RoamStore, PreconditionFailed } from './adapters/adapter.interface'
import { roamedFields } from './categories'
import { explode, withEffective, stripDefaults, compareAs, sharedGroupBase, ungroupDeviceOnly, applyKeys, hashAll, hashValue, merge3, diffCount, diffKeys, describeKey, splitPlatform, sharedIds, HashMap, KeyMap } from './keyspace'
import { EncryptionParams, newEncryptionParams, deriveKey, encryptData, decryptData } from './crypto'

export type RoamStatus = 'idle' | 'syncing' | 'synced' | 'offline' | 'locked' | 'waiting' | 'unencrypted' | 'error'

interface Envelope {
  format: 'tabby-config-roam'
  version: 2
  /** Random per created document; a new id means a new history, so earlier bases do not apply. */
  id?: string
  updatedAt: string
  updatedBy: string
  encryption: EncryptionParams | null
  data: Record<string, any> | string
}

/** What this device last agreed with the cloud on. */
export interface RoamState {
  etag: string
  base: HashMap
  encrypted: boolean
  /** Id of the cloud document the base belongs to. */
  docId?: string
}

export interface StateStore {
  load(): RoamState | null
  save(state: RoamState | null): void
}

export interface CloudInfo {
  updatedBy: string
  updatedAt: string
}

export interface EngineHost {
  /** Shown to other devices as the author of a change. */
  deviceName(): string
  /** `process.platform`; names this device's per-OS slot in the cloud document. */
  readonly platform: string
  readLocal(): Record<string, any>
  writeLocal(config: Record<string, any>): Promise<void>
  categories(): Record<string, boolean>
  passphrase(): string
  storePassphrase(passphrase: string): void
  /** Tabby's defaults on this platform; values equal to them count as not set. */
  defaults(): Record<string, any>
  /** Keys whose Tabby default differs by OS; they roam with the value in effect instead of counting as not set. */
  osDependentKeys(): ReadonlySet<string>
  /** Tabby's defaults for one profile (base, provider, global and group defaults merged), as its own cleanup uses them. */
  profileDefaults(profile: Record<string, any>): Record<string, any>
  /** False once this window no longer runs roaming; checked right before every write. */
  active(): boolean
  /** False while Tabby cannot save its config without prompting, e.g. an encrypted config with the vault locked. */
  localWritable(): boolean
  log(message: string, level?: 'info' | 'success' | 'error'): void
  notify(message: string): void
}

/**
 * OS-dependent keys this device already agreed on with the cloud. Only these fall back to Tabby's local default
 * when left out: an untouched one is no opinion, and filling it in would overwrite another device's choice.
 */
function agreedKeys(osDependent: ReadonlySet<string>, base: HashMap | undefined): Set<string> {
  return new Set([...osDependent].filter(k => base?.[k] !== undefined))
}

/**
 * The keys to write back to the cloud: what the merge changed, over the cloud's own values. A key this device reads as
 * its own default, or a profile it reads without Tabby's defaults, may mean something else elsewhere; a push leaves it as is.
 */
function cloudKeys(raw: KeyMap, seen: KeyMap, merged: KeyMap): KeyMap {
  const out = new Map(raw)
  for (const k of seen.keys()) if (!merged.has(k)) out.delete(k)
  for (const [k, v] of merged) if (!raw.has(k) || hashValue(v) !== hashValue(seen.get(k))) out.set(k, v)
  return out
}

/** Checks that failed this many times in a row are retried only every BACKOFF_MS. */
export const BACKOFF_AFTER = 3
export const BACKOFF_MS = 5 * 60_000

/** The cloud config is encrypted and this device cannot open it. */
export class LockedError extends Error {}

/** Roaming waits for something the user has to do in Tabby, such as unlocking the vault. */
export class WaitingError extends Error {}

/** This window stopped running roaming (another window took over, or roaming restarted) before it could write. */
export class InactiveError extends Error {}

/** The cloud config was encrypted when last agreed on and is plaintext now; only the user can tell removal from tampering. */
export class UnencryptedError extends Error {}

interface Remote extends CloudInfo {
  etag: string
  id?: string
  encryption: EncryptionParams | null
  data: Record<string, any>
}

const NETWORK_CODES = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN']
/** The same failures as text: a credential helper such as aws_signing_helper reports them only in its output. */
const NETWORK_TEXT = new RegExp(`\\b(${NETWORK_CODES.join('|')})\\b|no such host|network is unreachable|connection refused|i/o timeout|could not resolve host|name resolution`, 'i')

function isNetworkError(e: any): boolean {
  if (e?.$metadata?.httpStatusCode) return false
  return NETWORK_CODES.includes(e?.code) || e?.name === 'TimeoutError' || NETWORK_TEXT.test(String(e?.message ?? ''))
}

/** A network failure as users read it: the host that could not be reached, not the helper's command line. */
function offlineMessage(e: any): string {
  const host = /(?:lookup|ENOTFOUND|EAI_AGAIN)\s+([\w.-]*\w)/.exec(String(e?.message ?? ''))?.[1] ?? e?.hostname
  return host ? `Can't reach ${host}` : 'Can\'t reach the cloud'
}

/** Base entries of fields that are not roamed right now, kept so turning a category back on still knows what was agreed. */
function exceptFields(base: HashMap, fields: string[]): HashMap {
  return Object.fromEntries(Object.entries(base).filter(([k]) => !fields.includes(k.split(/[.#]/, 1)[0])))
}

/** Base entries that belong to the currently roamed fields. */
function onlyFields(base: HashMap, fields: string[]): HashMap {
  return Object.fromEntries(Object.entries(base).filter(([k]) => fields.includes(k.split(/[.#]/, 1)[0])))
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

/** Up to three keys by their user-facing names, looking values up in `maps` in turn. */
/** Names `keys` as they stand in `result`, marking those it no longer has as removed; `maps` supply their names. */
function describeKeys(keys: string[], result: KeyMap, ...maps: KeyMap[]): string {
  const names = keys.slice(0, 3).map(k => {
    const name = describeKey(k, [result, ...maps].find(m => m.has(k))?.get(k))
    return result.has(k) ? name : `removed ${name}`
  })
  return keys.length > 3 ? `${names.join(', ')} and ${keys.length - 3} more` : names.join(', ')
}

function sameEncryption(a: EncryptionParams | null, b: EncryptionParams | null): boolean {
  return a === b || (!!a && !!b && a.salt === b.salt && a.iterations === b.iterations)
}

function parseEnvelope(body: Buffer): Envelope {
  const env = JSON.parse(body.toString('utf-8'))
  if (env?.format !== 'tabby-config-roam' || env.version !== 2) {
    throw new Error('The cloud object is not a Config Roam v2 document')
  }
  return env
}

/** Who last wrote a cloud document and whether it is encrypted, without decrypting it. */
export function describeCloudDocument(body: Buffer): CloudInfo & { encrypted: boolean } {
  const env = parseEnvelope(body)
  return { updatedBy: env.updatedBy, updatedAt: env.updatedAt, encrypted: !!env.encryption }
}

/** Reconciles the local Tabby config with the single cloud document. All operations run one at a time. */
export class RoamEngine {
  status: RoamStatus = 'idle'
  message = ''
  lastCheckedAt: Date | null = null
  /** Cloud encryption state as last seen; null until the first successful read or when the cloud is empty. */
  cloudEncrypted: boolean | null = null
  lastChange: CloudInfo | null = null
  /** Local keys not yet in the cloud, as of the last attempt. */
  pending = 0
  /** This device has its own vault that differs from the cloud's and has never been agreed on; it is not roamed. */
  vaultHeld = false
  /** Failed checks in a row; waiting for a passphrase or the vault does not count. */
  failures = 0
  private warnedUnconditional = false
  private stopped = false
  /** Bumped when a pass is abandoned, so that pass writes nothing if it ever resumes. */
  private generation = 0
  /** A pass can hang on a credential prompt or helper with no timeout of its own. */
  passTimeoutMs = 120_000
  private lastDrift = ''

  private remote: Remote | null = null
  private chain: Promise<unknown> = Promise.resolve()
  private queued: Promise<void> | null = null
  private keyCache: { passphrase: string; salt: string; iterations: number; key: Buffer } | null = null
  private newParams: EncryptionParams | null = null
  private lastFailure = ''
  private lastDuplicateWarning = ''

  constructor(private store: RoamStore, private state: StateStore, private host: EngineHost) {}

  /** True while scheduled checks should wait: after BACKOFF_AFTER failures, at most one check per BACKOFF_MS. */
  backingOff(now: number = Date.now()): boolean {
    return this.failures >= BACKOFF_AFTER && !!this.lastCheckedAt && now - this.lastCheckedAt.getTime() < BACKOFF_MS
  }

  get conditionalWrites(): boolean {
    return this.store.conditionalWrites
  }

  /** Requests made while a reconcile is waiting to start share it, so no change is left behind. */
  /** Called when this engine is replaced or its window stops leading; a pass in flight then writes nothing more. */
  stop(): void {
    this.stopped = true
  }

  private guard(generation = this.generation): void {
    if (this.stopped || generation !== this.generation || !this.host.active()) throw new InactiveError('Another Tabby window took over roaming before this action finished; try again.')
  }

  reconcile(): Promise<void> {
    if (!this.queued) {
      const run = this.chain.then(() => {
        this.queued = null
        return this.sync().catch(() => undefined)
      })
      this.queued = run
      this.chain = run
    }
    return this.queued
  }

  /** Verifies `passphrase` against the cloud document, stores it and reconciles. */
  unlock(passphrase: string): Promise<void> {
    return this.exclusive(async () => {
      const res = await this.store.get()
      if (res.kind !== 'ok') throw new Error('The cloud has no config yet')
      const env = parseEnvelope(res.body)
      if (env.encryption) {
        const key = await this.key(passphrase, env.encryption)
        try {
          decryptData(env.data as string, key)
        } catch {
          throw new Error('Passphrase does not match the cloud config.')
        }
      }
      this.host.storePassphrase(passphrase)
      await this.sync()
    })
  }

  /** Rewrites the cloud document encrypted with `passphrase`, or in plaintext when it is empty. */
  setEncryption(passphrase: string): Promise<void> {
    return this.exclusive(async () => {
      for (let attempt = 0; attempt < 5; attempt++) {
        await this.sync()
        const remote = this.remote!
        const encryption = passphrase ? newEncryptionParams() : null
        let etag: string
        try {
          const body = await this.seal(remote.data, encryption, passphrase, remote.id)
          this.guard()
          etag = await this.store.put(body, { ifMatch: remote.etag })
        } catch (e) {
          if (e instanceof PreconditionFailed) continue
          throw e
        }
        this.host.storePassphrase(passphrase)
        this.remote = { ...remote, etag, encryption, updatedBy: this.host.deviceName(), updatedAt: new Date().toISOString() }
        this.cloudEncrypted = !!encryption
        const saved = this.state.load()
        this.guard()
        this.state.save({ etag, base: saved?.base ?? {}, encrypted: !!encryption, docId: remote.id })
        this.host.log(encryption ? 'Cloud config encrypted with the new passphrase' : 'Encryption removed; the cloud config is plaintext', 'success')
        return
      }
      throw new Error('The cloud config keeps changing; try again.')
    })
  }

  /** The user removed encryption on another device: drop the passphrase here and roam the plaintext cloud. */
  acceptUnencrypted(): Promise<void> {
    return this.exclusive(async () => {
      const saved = this.state.load()
      this.guard()
      if (saved) this.state.save({ ...saved, encrypted: false })
      this.host.storePassphrase('')
      this.host.log('Accepted the unencrypted cloud config; cleared this device\'s passphrase')
      await this.sync()
    })
  }

  /** Rejects a plaintext cloud: writes this device's roamed settings back, encrypted, as a new document. */
  reencrypt(): Promise<void> {
    return this.exclusive(async () => {
      const passphrase = this.host.passphrase()
      if (!passphrase) throw new Error('This device has no passphrase to encrypt with.')
      const res = await this.store.get()
      const fields = roamedFields(this.host.categories())
      const localConfig = this.host.readLocal()
      const defaults = this.host.defaults()
      const osDependent = this.host.osDependentKeys()
      const local = this.compareProfiles(explode(withEffective(localConfig, defaults, agreedKeys(osDependent, this.state.load()?.base)), fields, defaults, osDependent))
      const [platform, shared] = splitPlatform(local)
      const data: Record<string, any> = {}
      applyKeys(data, shared, fields, localConfig)
      const slotData: Record<string, any> = {}
      applyKeys(slotData, platform, fields, localConfig)
      if (Object.keys(slotData).length) data[`@${this.host.platform}`] = slotData
      const encryption = newEncryptionParams()
      const docId = randomBytes(8).toString('hex')
      let etag: string
      try {
        const body = await this.seal(data, encryption, passphrase, docId)
        this.guard()
        etag = await this.store.put(body, res.kind === 'ok' ? { ifMatch: res.etag } : { ifNoneMatch: '*' })
      } catch (e) {
        if (e instanceof PreconditionFailed) throw new Error('The cloud config changed meanwhile; try again.')
        throw e
      }
      this.remote = { etag, id: docId, encryption, data, updatedBy: this.host.deviceName(), updatedAt: new Date().toISOString() }
      this.guard()
      this.state.save({ etag, base: hashAll(local), encrypted: true, docId })
      this.cloudEncrypted = true
      this.status = 'synced'
      this.message = ''
      this.lastFailure = ''
      this.host.log('Re-encrypted the cloud config with this device\'s settings', 'success')
    })
  }

  /** Deletes the cloud document; the next reconcile treats this device as joining an empty cloud. */
  clearCloud(): Promise<void> {
    return this.exclusive(async () => {
      this.guard()
      await this.store.deleteAll()
      this.state.save(null)
      this.remote = null
      this.cloudEncrypted = null
      this.lastChange = null
      this.host.log('Cloud data cleared', 'success')
    })
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn)
    this.chain = run.catch(() => undefined)
    return run
  }

  private async sync(): Promise<void> {
    this.status = 'syncing'
    try {
      for (let conflicts = 0; await this.timed(this.pass(this.generation));) {
        if (++conflicts >= 5) throw new Error('The cloud config keeps changing; retrying on the next check.')
      }
      this.status = 'synced'
      this.message = ''
      this.lastFailure = ''
      this.failures = 0
    } catch (e: any) {
      if (e instanceof InactiveError) {
        this.status = 'idle'
        throw e
      }
      const status: RoamStatus = e instanceof LockedError ? 'locked' : e instanceof WaitingError ? 'waiting' : e instanceof UnencryptedError ? 'unencrypted' : isNetworkError(e) ? 'offline' : 'error'
      if (status === 'offline' || status === 'error') this.failures++
      this.fail(status, status === 'offline' ? offlineMessage(e) : e?.message || String(e))
      throw e
    } finally {
      this.lastCheckedAt = new Date()
    }
  }

  /** The OS reports no network: shows Offline without trying the cloud. */
  noNetwork(): void {
    if (this.status !== 'syncing') this.fail('offline', 'No network')
  }

  /** An outage logs one plain line until a check succeeds; the plugin's own failures log in red whenever they change. */
  private fail(status: RoamStatus, message: string): void {
    this.status = status
    this.message = message
    const failure = `${status}: ${message}`
    if (status === 'offline') {
      if (!this.lastFailure.startsWith('offline:')) this.host.log(`Offline: ${message.charAt(0).toLowerCase()}${message.slice(1)}; roaming resumes once the network is back`)
    } else if (failure !== this.lastFailure) {
      this.host.log(message, 'error')
    }
    this.lastFailure = failure
  }

  private async timed(pass: Promise<boolean>): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        this.generation++
        reject(new Error(`A check took longer than ${Math.round(this.passTimeoutMs / 1000)} s (for example waiting for AWS credentials) and was abandoned; roaming tries again on the next check.`))
      }, this.passTimeoutMs)
    })
    pass.catch(() => undefined)
    try {
      return await Promise.race([pass, timeout])
    } finally {
      clearTimeout(timer)
    }
  }

  /** One reconcile attempt; returns true when the write lost a race and the attempt must be redone. */
  private async pass(generation: number): Promise<boolean> {
    const guard = (): void => this.guard(generation)
    if (!this.host.localWritable()) throw new WaitingError('Tabby\'s vault is locked, and your config file is encrypted with it. Roaming resumes once you unlock the vault.')
    let fields = roamedFields(this.host.categories())
    const defaults = this.host.defaults()
    const osDependent = this.host.osDependentKeys()
    const saved = this.state.load()
    let agreed = agreedKeys(osDependent, saved?.base)
    const explodeLocal = (c: Record<string, any>): KeyMap => this.compareProfiles(explode(withEffective(c, defaults, agreed), fields, defaults, osDependent))
    const localConfig = this.host.readLocal()
    let local: KeyMap = explodeLocal(localConfig)
    let localHashes = hashAll(local)
    this.warnSharedIds(localConfig, fields)
    this.pending = diffCount(localHashes, onlyFields(saved?.base ?? {}, fields))

    const cached = this.remote && saved && this.remote.etag && this.remote.etag === saved.etag ? this.remote : null
    const res = await this.store.get(cached?.etag)
    const remote = res.kind === 'not-modified' ? cached : res.kind === 'missing' ? null : await this.open(res.body, res.etag)
    // An abandoned check that resumes would log and show a state that is no longer current.
    if (generation !== this.generation) return false
    this.remote = remote
    this.cloudEncrypted = remote ? !!remote.encryption : null
    this.lastChange = remote
    // Without the passphrase, a plaintext document is the only thing a writer to the storage can plant.
    if (remote && !remote.encryption && saved?.encrypted) {
      throw new UnencryptedError(`The cloud config is no longer encrypted (last change by ${remote.updatedBy} at ${new Date(remote.updatedAt).toLocaleString()}). Accept it only if you removed encryption on another device.`)
    }
    // The base only applies to the document it was agreed on; a re-created cloud is a fresh start, not a list of deletions.
    const sameDoc = !!remote && !!saved && saved.docId === remote.id
    // 0.5.4 hashed groups whole; the cloud's copy first, so an edit made here before upgrading still counts as this device's.
    const base = sameDoc ? sharedGroupBase(saved!.base, remote!.data, localConfig) : null
    const keep = base ? exceptFields(base, fields) : {}
    const docId = remote ? remote.id : randomBytes(8).toString('hex')
    if (!sameDoc && agreed.size) {
      agreed = new Set()
      local = explodeLocal(localConfig)
      localHashes = hashAll(local)
    }
    const save = (etag: string, hashes: HashMap, encrypted: boolean): void => {
      guard()
      this.state.save({ etag, base: { ...keep, ...hashes }, encrypted, docId })
    }

    // The vault is one encrypted blob: replacing a vault this device never shared would lose its secrets.
    const held = fields.includes('vault') && localConfig.vault !== undefined && remote?.data.vault !== undefined
      && !base?.vault && hashValue(localConfig.vault) !== hashValue(remote.data.vault)
    if (held && !this.vaultHeld) this.host.log('This device has its own vault, different from the cloud one; it is kept here and not roamed.', 'error')
    this.vaultHeld = held
    if (held) {
      fields = fields.filter(f => f !== 'vault')
      local = explodeLocal(localConfig)
      localHashes = hashAll(local)
    }

    // Per-OS keys come from this platform's slot; until a device of this OS creates it, local values stand.
    const slot = `@${this.host.platform}`
    const remoteData = remote?.data ?? {}
    const remoteSlot: Record<string, any> | undefined = remoteData[slot]
    const localPlatform = splitPlatform(local)[0]
    const remoteShared = splitPlatform(this.compareProfiles(explode(remoteData, fields, defaults, osDependent)))[1]
    const remotePlatform = remoteSlot ? splitPlatform(this.compareProfiles(explode(remoteSlot, fields, defaults, osDependent)))[0] : localPlatform
    const remoteKeys = new Map([...remoteShared, ...remotePlatform])
    const remoteHashes = hashAll(remoteKeys)
    const { merged, conflicts } = merge3(base, local, remoteKeys)
    const mergedHashes = hashAll(merged)
    if (!base && remote) {
      this.host.log(`Joined the cloud config last changed by ${remote.updatedBy}`)
    } else if (base && conflicts.length) {
      const removed = conflicts.filter(k => !merged.has(k))
      const changed = conflicts.filter(k => merged.has(k) && local.has(k))
      const restored = conflicts.filter(k => merged.has(k) && !local.has(k))
      if (changed.length) this.host.log(`This device and ${remote!.updatedBy} both changed ${describeKeys(changed, merged, local)}; kept the cloud value`)
      if (restored.length) this.host.log(`${remote!.updatedBy} changed ${describeKeys(restored, merged)}, which this device had removed; restored here`)
      if (removed.length) this.host.log(`${remote!.updatedBy} removed ${describeKeys(removed, local)}, which this device had changed; removed here too`)
    }

    const toLocal = diffCount(mergedHashes, localHashes)
    if (toLocal && remote) {
      // Edits made while the cloud was being read would be overwritten: merge again with them.
      const fresh = this.host.readLocal()
      if (diffCount(hashAll(explodeLocal(fresh)), localHashes)) return true
      const next = { ...fresh }
      applyKeys(next, merged, fields, remoteData, remoteSlot ?? {}, fresh)
      if (fields.includes('groups')) ungroupDeviceOnly(fresh, next)
      const written = hashAll(explodeLocal(next))
      guard()
      await this.host.writeLocal(next)
      // A save or reload from another window can land around the write; agreeing on the cloud then would push a revert.
      // The same difference twice in a row is Tabby normalising the value, not a race, so it no longer retries.
      const drift = diffKeys(hashAll(explodeLocal(this.host.readLocal())), written).sort().join('\n')
      if (drift && drift !== this.lastDrift) {
        this.lastDrift = drift
        return true
      }
      this.lastDrift = ''
      // Until the push below lands, the cloud state is what both sides agree on.
      // Without this OS's slot the cloud holds none of its per-OS keys, so local ones are not agreed yet.
      save(remote.etag, remoteSlot ? remoteHashes : hashAll(remoteShared), !!remote.encryption)
      this.host.log(`Applied ${plural(toLocal, 'change')} from ${remote.updatedBy}: ${describeKeys(diffKeys(mergedHashes, localHashes), merged, local)}`, 'success')
      this.host.notify(`Config updated from ${remote.updatedBy}`)
    }

    const encryption = this.targetEncryption(remote)
    const uploads = [...new Set([...diffKeys(mergedHashes, remoteHashes), ...!remoteSlot ? localPlatform.keys() : []])]
    const toCloud = uploads.length
    if (!remote || toCloud || !sameEncryption(encryption, remote.encryption)) {
      const [mergedPlatform, mergedShared] = splitPlatform(merged)
      const data = { ...remoteData }
      applyKeys(data, cloudKeys(splitPlatform(explode(remoteData, fields))[1], remoteShared, mergedShared), fields, remoteData, localConfig)
      const slotData = { ...remoteSlot ?? {} }
      applyKeys(slotData, cloudKeys(splitPlatform(explode(remoteSlot ?? {}, fields))[0], remotePlatform, mergedPlatform), fields, remoteSlot ?? {}, localConfig)
      if (remoteSlot || Object.keys(slotData).length) data[slot] = slotData
      let etag: string
      try {
        const body = await this.seal(data, encryption, this.host.passphrase(), docId)
        guard()
        etag = await this.store.put(body, remote ? { ifMatch: remote.etag } : { ifNoneMatch: '*' })
      } catch (e) {
        if (e instanceof PreconditionFailed) return true
        throw e
      }
      if (!this.store.conditionalWrites && !this.warnedUnconditional) this.host.log('This storage does not honour conditional writes; edits made on two devices at the same moment fall back to last-writer-wins.', 'error')
      this.warnedUnconditional ||= !this.store.conditionalWrites
      this.remote = { etag, id: docId, encryption, data, updatedBy: this.host.deviceName(), updatedAt: new Date().toISOString() }
      this.cloudEncrypted = !!encryption
      this.lastChange = this.remote
      save(etag, mergedHashes, !!encryption)
      // Best effort: a missing README never blocks roaming.
      if (!remote) await this.store.writeReadme().catch(() => undefined)
      this.host.log(!remote ? 'Cloud config created from this device' : toCloud ? `Uploaded ${plural(toCloud, 'change')}: ${describeKeys(uploads, merged, remoteKeys)}` : 'Cloud config re-encrypted', 'success')
    } else if (!toLocal && (!sameDoc || saved?.etag !== remote.etag || diffCount(saved!.base, { ...keep, ...mergedHashes }))) {
      save(remote.etag, mergedHashes, !!remote.encryption)
    }
    this.pending = 0
    return false
  }

  /**
   * Tabby writes defaults into stored profiles when it reads them (connecting, the profile selector); those are not edits.
   * Profiles compare as Tabby's own cleanup would store them but are stored and sent as Tabby stored them, since some
   * Tabby code reads stored profiles without defaults (the provider by `type`, WinSCP's jump host user).
   */
  private compareProfiles(keys: KeyMap): KeyMap {
    for (const [k, v] of keys) {
      if (k.startsWith('profiles#') && v && typeof v === 'object') compareAs(v, stripDefaults(v, { ...this.host.profileDefaults(v as Record<string, any>), type: undefined }))
    }
    return keys
  }

  /** Tabby may mix up items that share an id; say so once so the user can re-create one. */
  private warnSharedIds(config: Record<string, any>, fields: string[]): void {
    const warning = ['profiles', 'groups'].filter(f => fields.includes(f)).flatMap(f => sharedIds(config[f]).map(names =>
      `${f === 'profiles' ? 'Profiles' : 'Groups'} ${names.map(n => `“${n}”`).join(' and ')} share one id, so Tabby may mix them up. Re-create one of them to give it its own id.`,
    )).join(' ')
    if (warning && warning !== this.lastDuplicateWarning) this.host.log(warning, 'error')
    this.lastDuplicateWarning = warning
  }

  /** The cloud's encryption state wins, except that a passphrase set while roaming was off encrypts the next write. */
  private targetEncryption(remote: Remote | null): EncryptionParams | null {
    if (remote?.encryption) return remote.encryption
    if (!this.host.passphrase()) return null
    this.newParams ??= newEncryptionParams()
    return this.newParams
  }

  private async open(body: Buffer, etag: string): Promise<Remote> {
    const env = parseEnvelope(body)
    let data = env.data
    if (env.encryption) {
      const passphrase = this.host.passphrase()
      if (!passphrase) throw new LockedError('The cloud config is encrypted. Enter its passphrase to roam on this device.')
      try {
        data = decryptData(env.data as string, await this.key(passphrase, env.encryption))
      } catch {
        throw new LockedError('This device\'s passphrase does not match the cloud config. It may have been changed on another device.')
      }
    }
    return { etag, id: env.id, encryption: env.encryption, data: data as Record<string, any>, updatedBy: env.updatedBy, updatedAt: env.updatedAt }
  }

  private async seal(data: Record<string, any>, encryption: EncryptionParams | null, passphrase: string, id: string | undefined): Promise<Buffer> {
    const env: Envelope = {
      format: 'tabby-config-roam',
      version: 2,
      id,
      updatedAt: new Date().toISOString(),
      updatedBy: this.host.deviceName(),
      encryption,
      data: encryption ? encryptData(data, await this.key(passphrase, encryption)) : data,
    }
    return Buffer.from(JSON.stringify(env, null, 2), 'utf-8')
  }

  private async key(passphrase: string, params: EncryptionParams): Promise<Buffer> {
    const c = this.keyCache
    if (c && c.passphrase === passphrase && c.salt === params.salt && c.iterations === params.iterations) return c.key
    const key = await deriveKey(passphrase, params)
    this.keyCache = { passphrase, salt: params.salt, iterations: params.iterations, key }
    return key
  }
}
