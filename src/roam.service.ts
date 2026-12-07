import { Inject, Injectable, NgZone } from '@angular/core'
import { ConfigProvider, ConfigService, NotificationsService, ProfilesService, VaultService, configMerge } from 'tabby-core'
import { debounceTime } from 'rxjs/operators'
import * as os from 'os'
import { randomBytes } from 'crypto'
import * as yaml from 'js-yaml'
import { S3Adapter } from './adapters/s3.adapter'
import { listProfiles } from './aws-profiles'
import { SYNC_CATEGORIES } from './categories'
import { RoamEngine, RoamStatus, CloudInfo, describeCloudDocument, BACKOFF_AFTER, BACKOFF_MS } from './engine'
import { osDependentKeys } from './keyspace'
import { LocalStorageState } from './state'
import { S3_FIELDS, StorageSettings } from './storage-settings'
import { LeaderLease, WindowBus, WindowRequest, BEAT_MS, VIEW_KEY } from './windows'

declare const PLUGIN_VERSION: string

export interface LogEntry {
  /** ISO timestamp */
  time: string
  message: string
  level: 'info' | 'success' | 'error'
}

export interface TestStep {
  label: string
  state: 'ok' | 'warn' | 'error' | 'skipped'
  detail: string
}

/** What the settings page shows; the leading window publishes it for the others. */
export interface RoamView {
  running: boolean
  status: RoamStatus
  message: string
  /** ISO timestamp */
  lastCheckedAt: string | null
  lastChange: CloudInfo | null
  cloudEncrypted: boolean | null
  vaultHeld: boolean
  pending: number
  /** Failed checks in a row: scheduled checks run only every BACKOFF_MINUTES. */
  backoff: boolean
}

export const BACKOFF_MINUTES = BACKOFF_MS / 60_000

const IDLE_VIEW: RoamView = { running: false, status: 'idle', message: '', lastCheckedAt: null, lastChange: null, cloudEncrypted: null, vaultHeld: false, pending: 0, backoff: false }

/** The view the leader window last shared. */
function loadView(): RoamView {
  try {
    return JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null') ?? IDLE_VIEW
  } catch {
    return IDLE_VIEW
  }
}

export const MIN_INTERVAL_SECONDS = 10
const LOG_KEY = 'tabby-config-roam:log'
const LOG_LIMIT = 200
export const DEFAULT_INTERVAL_SECONDS = 30

function loadLog(): LogEntry[] {
  try {
    const entries = JSON.parse(localStorage.getItem(LOG_KEY) ?? '[]')
    return Array.isArray(entries) ? entries : []
  } catch {
    return []
  }
}

/**
 * Roaming for this device. Every Tabby window loads the plugin, but only the window holding the leader lease runs the
 * engine; the others show the state it publishes and forward user actions to it.
 */
@Injectable({ providedIn: 'root' })
export class RoamService {
  logs: LogEntry[] = loadLog()
  readonly hostname = os.hostname()
  readonly platformLabel = ({ darwin: 'macOS', win32: 'Windows', linux: 'Linux' } as Record<string, string>)[process.platform] ?? process.platform

  private engine: RoamEngine | null = null
  private timer: any = null
  private storageFingerprint = ''
  private loggedName = ''
  private loggedCategories: Record<string, boolean> = {}
  private runningInterval = 0
  private lease: LeaderLease
  private bus: WindowBus
  // A window opened after the leader's last change would otherwise show Idle until the next one.
  private followerView: RoamView = loadView()
  private published = ''
  private onFocus = (): void => {
    const last = this.engine?.lastCheckedAt?.getTime() ?? 0
    // Coming back to Tabby after sleep is when a network outage most likely ended.
    if (Date.now() - last > MIN_INTERVAL_SECONDS * 1000) this.check(this.engine?.status === 'offline')
  }
  private onOnline = (): void => this.check(true)
  private onOffline = (): void => this.engine?.noNetwork()

  constructor(
    private config: ConfigService,
    private notifications: NotificationsService,
    private vault: VaultService,
    zone: NgZone,
    @Inject(ConfigProvider) private configProviders: ConfigProvider[],
    private profiles: ProfilesService,
  ) {
    const newId = (): string => randomBytes(6).toString('hex')
    this.bus = new WindowBus(localStorage, newId)
    this.lease = new LeaderLease(localStorage, newId(), leader => leader ? this.lead() : this.follow())
    window.addEventListener('storage', e => this.onStorage(e.key))
    window.addEventListener('beforeunload', () => this.lease.release())
    window.addEventListener('focus', () => {
      if (!this.lease.isLeader && this.roam.enabled) this.bus.send('focus').catch(() => undefined)
    })
    this.config.ready$.subscribe(() => {
      this.lease.tick()
      setInterval(() => this.lease.tick(), BEAT_MS)
      zone.runOutsideAngular(() => setInterval(() => this.publish(), 1000))
    })
    this.config.changed$.pipe(debounceTime(2000)).subscribe(() => this.onConfigChanged())
  }

  get isLeader(): boolean {
    return this.lease.isLeader
  }

  get view(): RoamView {
    if (!this.lease.isLeader) return this.followerView
    const e = this.engine
    if (!e) return IDLE_VIEW
    return {
      running: true,
      status: e.status,
      message: e.message,
      lastCheckedAt: e.lastCheckedAt?.toISOString() ?? null,
      lastChange: e.lastChange ? { updatedBy: e.lastChange.updatedBy, updatedAt: e.lastChange.updatedAt } : null,
      cloudEncrypted: e.cloudEncrypted,
      vaultHeld: e.vaultHeld,
      pending: e.pending,
      backoff: e.failures >= BACKOFF_AFTER,
    }
  }

  private get roam(): any {
    return this.config.store.configRoam
  }

  /**
   * 0.4 settings never stored a provider and kept a custom endpoint under S3; they mean S3-compatible. A provider the
   * user picked is stored, so it is never overridden.
   */
  normalizeProvider(): void {
    const stored = (yaml.load(this.config.readRaw()) as any)?.configRoam
    if (stored && stored.adapter === undefined && this.roam.s3.endpoint) {
      this.roam.adapter = 's3-compatible'
      this.config.save()
    }
  }

  /** The applied storage settings, as a plain value. */
  storageSettings(): StorageSettings {
    const s3 = this.roam.s3
    return { adapter: this.roam.adapter, s3: Object.fromEntries(S3_FIELDS.map(f => [f, s3[f] ?? ''])) as StorageSettings['s3'] }
  }

  /** Saves `settings` and, when roaming is on, reconnects with them at once. */
  async applyStorage(settings: StorageSettings): Promise<void> {
    this.roam.adapter = settings.adapter
    for (const f of S3_FIELDS) this.roam.s3[f] = settings.s3[f]
    await this.config.save()
    this.log('Storage settings applied')
    if (this.lease.isLeader) {
      if (this.roam.enabled) this.run()
    } else {
      await this.bus.send('restart')
    }
  }

  isConfigured(settings: StorageSettings = this.storageSettings()): boolean {
    const s3 = settings.s3
    const keys = !!(s3.accessKeyId && s3.secretAccessKey)
    switch (settings.adapter) {
      case 's3': return !!s3.bucket && (s3.auth === 'profile' ? !!s3.profile : keys)
      case 's3-compatible': return !!(s3.bucket && s3.endpoint) && keys
      default: return false
    }
  }

  /** Tabby's "Encrypt config file": the vault is re-encrypted on every save, so it cannot roam as one blob. */
  configEncrypted(): boolean {
    return !!this.config.store.encrypted
  }

  deviceName(): string {
    return String(this.roam.deviceName ?? '').trim() || this.hostname
  }

  intervalSeconds(): number {
    return Math.max(MIN_INTERVAL_SECONDS, Number(this.roam.syncIntervalSeconds) || DEFAULT_INTERVAL_SECONDS)
  }

  /** Starts roaming with the current settings, in whichever window leads. */
  start(): void {
    if (this.lease.isLeader) this.run()
    else this.bus.send('start').catch(() => undefined)
  }

  /** `reason`, e.g. the user turning roaming off, goes to the log. */
  stop(reason?: string): void {
    if (this.lease.isLeader) this.halt(reason)
    else this.bus.send('stop', reason).catch(() => undefined)
  }

  /** Checks the cloud now, even while failing checks are backing off. */
  async syncNow(): Promise<void> {
    if (!this.lease.isLeader) return this.bus.send('sync')
    await this.engine?.reconcile()
  }

  /** A scheduled check: skipped while the OS reports no network, and while backing off unless `retry`. */
  private check(retry = false): void {
    const e = this.engine
    if (!e) return
    if (!navigator.onLine) e.noNetwork()
    else if (retry || !e.backingOff()) e.reconcile()
  }

  unlock(passphrase: string): Promise<void> {
    return this.lease.isLeader ? this.running().unlock(passphrase) : this.bus.send('unlock', passphrase)
  }

  /** Re-encrypts the cloud config with `passphrase`, or removes encryption when it is empty. */
  setEncryption(passphrase: string): Promise<void> {
    return this.lease.isLeader ? this.running().setEncryption(passphrase) : this.bus.send('encryption', passphrase)
  }

  /** Takes a cloud config that is no longer encrypted, after the user confirms they removed encryption. */
  acceptUnencrypted(): Promise<void> {
    return this.lease.isLeader ? this.running().acceptUnencrypted() : this.bus.send('accept-unencrypted')
  }

  /** Overwrites a cloud config that is no longer encrypted with this device's settings, encrypted. */
  reencrypt(): Promise<void> {
    return this.lease.isLeader ? this.running().reencrypt() : this.bus.send('reencrypt')
  }

  private running(): RoamEngine {
    if (!this.engine) throw new Error('Roaming is not running.')
    return this.engine
  }

  /** (Re)creates the engine from the current settings and runs a first reconcile. */
  private run(): void {
    const wasRunning = !!this.engine
    this.halt()
    if (!this.isConfigured()) return
    const s3 = this.roam.s3
    this.storageFingerprint = this.storageFingerprintOf()
    this.runningInterval = this.intervalSeconds()
    const scope = [this.roam.adapter === 's3-compatible' ? s3.endpoint : 'aws', s3.bucket, s3.prefix].join('|')
    const osDependent = osDependentKeys(this.configProviders.map(p => p.platformDefaults))
    this.engine = new RoamEngine(this.createStore(), new LocalStorageState(scope), {
      deviceName: () => this.deviceName(),
      platform: process.platform,
      readLocal: () => (yaml.load(this.config.readRaw()) as Record<string, any>) ?? {},
      writeLocal: cfg => this.config.writeRaw(yaml.dump(cfg)),
      // Read per id: the config proxy does not reliably spread.
      categories: () => Object.fromEntries(SYNC_CATEGORIES.map(c => [c.id, !!this.roam.categories[c.id] && !(c.id === 'vault' && this.configEncrypted())])),
      passphrase: () => this.roam.encryptionPassphrase || '',
      storePassphrase: p => {
        this.roam.encryptionPassphrase = p
        this.config.save()
      },
      defaults: () => this.config.getDefaults(),
      osDependentKeys: () => osDependent,
      profileDefaults: p => this.profiles.getProfileDefaults(p as any).reduce(configMerge, {}),
      active: () => this.lease.holds(),
      localWritable: () => !this.configEncrypted() || this.vault.isOpen(),
      log: (m, l) => this.log(m, l),
      notify: m => this.notifications.info(m),
    })
    this.timer = setInterval(() => this.check(), this.intervalSeconds() * 1000)
    window.addEventListener('focus', this.onFocus)
    window.addEventListener('online', this.onOnline)
    window.addEventListener('offline', this.onOffline)
    if (!wasRunning) this.log(`Roaming started on “${this.deviceName()}” (v${PLUGIN_VERSION}); checking the cloud every ${this.intervalSeconds()} s`)
    this.loggedName = this.deviceName()
    this.loggedCategories = this.categoryToggles()
    this.engine.reconcile()
  }

  private halt(reason?: string): void {
    if (reason) this.log(reason)
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    window.removeEventListener('focus', this.onFocus)
    window.removeEventListener('online', this.onOnline)
    window.removeEventListener('offline', this.onOffline)
    this.engine?.stop()
    this.engine = null
  }

  /** Runs the storage operations roaming uses, step by step, leaving nothing behind. */
  /** Tests `settings`, applied or not, leaving nothing behind. */
  async testConnection(settings: StorageSettings = this.storageSettings()): Promise<TestStep[]> {
    if (!this.isConfigured(settings)) return [{ label: 'Settings', state: 'error', detail: 'Fill in the storage settings and credentials first.' }]
    const store = this.createStore(settings)
    const steps: TestStep[] = []
    try {
      const res = await store.get()
      if (res.kind === 'ok') {
        try {
          const info = describeCloudDocument(res.body)
          steps.push({ label: 'Read', state: 'ok', detail: `cloud config found: last change by ${info.updatedBy} at ${new Date(info.updatedAt).toLocaleString()}, ${info.encrypted ? 'encrypted' : 'not encrypted'}` })
        } catch (e: any) {
          steps.push({ label: 'Read', state: 'warn', detail: e.message })
        }
      } else {
        steps.push({ label: 'Read', state: 'ok', detail: 'no cloud config yet; the first sync creates it' })
      }
    } catch (e: any) {
      steps.push({ label: 'Read', state: 'error', detail: e.message || String(e) })
      steps.push({ label: 'Write & delete', state: 'skipped', detail: 'skipped' })
      return steps
    }
    try {
      const { conditional } = await store.probeWrite()
      steps.push({ label: 'Write & delete', state: 'ok', detail: 'temporary test object created and removed' })
      steps.push(conditional
        ? { label: 'Conditional writes', state: 'ok', detail: 'supported; concurrent edits are merged safely' }
        : { label: 'Conditional writes', state: 'warn', detail: 'not supported by this store; simultaneous edits on two devices fall back to last-writer-wins' })
    } catch (e: any) {
      steps.push({ label: 'Write & delete', state: 'error', detail: e.message || String(e) })
    }
    return steps
  }

  /** Deletes the plugin's cloud files and turns roaming off on this device. */
  async clearCloud(): Promise<void> {
    if (!this.lease.isLeader) return this.bus.send('clear')
    if (!this.isConfigured()) throw new Error('S3 storage is not configured')
    // Stop first so no reconcile queued after the deletion re-uploads this device's config.
    const engine = this.engine
    this.halt('Roaming turned off')
    this.roam.enabled = false
    await this.config.save()
    if (engine) {
      await engine.clearCloud()
    } else {
      await this.createStore().deleteAll()
      this.log('Cloud data cleared', 'success')
    }
  }

  private lead(): void {
    this.normalizeProvider()
    if (this.roam.enabled) this.run()
  }

  private follow(): void {
    this.halt()
    this.published = ''
    this.followerView = loadView()
  }

  /** Runs on the leader for another window. */
  private async handle(request: WindowRequest): Promise<void> {
    switch (request.action) {
      case 'start': if (!this.engine) this.run(); return
      case 'restart': if (this.roam.enabled) this.run(); return
      case 'stop': this.halt(request.arg); return
      case 'sync': return this.syncNow()
      case 'focus': this.onFocus(); return
      case 'unlock': return this.unlock(request.arg ?? '')
      case 'encryption': return this.setEncryption(request.arg ?? '')
      case 'clear': return this.clearCloud()
      case 'accept-unencrypted': return this.acceptUnencrypted()
      case 'reencrypt': return this.reencrypt()
      default: throw new Error(`Unknown request ${request.action}`)
    }
  }

  private onStorage(key: string | null): void {
    this.bus.onStorage(key, this.lease.isLeader ? r => this.handle(r) : undefined)
    if (key === LOG_KEY || key === null) this.logs = loadLog()
    if (key === VIEW_KEY && !this.lease.isLeader) this.followerView = loadView()
  }

  /** Leader only: shares the view with the other windows when it changes. */
  private publish(): void {
    if (!this.lease.isLeader) return
    const view = JSON.stringify(this.view)
    if (view === this.published) return
    localStorage.setItem(VIEW_KEY, view)
    this.published = view
  }

  /** Leader only; other windows follow the config the leader roams. */
  private onConfigChanged(): void {
    if (!this.lease.isLeader) return
    // Runs after typing pauses, so a rename is logged once.
    if (this.engine && this.deviceName() !== this.loggedName) {
      this.loggedName = this.deviceName()
      this.log(`Device name changed to “${this.loggedName}”`)
    }
    if (this.engine) this.logCategoryChanges()
    if (!this.roam.enabled) {
      if (this.engine) this.halt('Roaming turned off')
    } else if (!this.engine) {
      this.run()
    } else if (this.storageFingerprint !== this.storageFingerprintOf() || this.runningInterval !== this.intervalSeconds()) {
      // Storage changes only arrive applied (Apply, Import), so reconnecting is safe.
      if (this.runningInterval !== this.intervalSeconds()) this.log(`Checking the cloud every ${this.intervalSeconds()} s`)
      this.run()
    } else {
      this.engine.reconcile()
    }
  }

  /** The categories switched on in the Categories tab. */
  private categoryToggles(): Record<string, boolean> {
    return Object.fromEntries(SYNC_CATEGORIES.map(c => [c.id, !!this.roam.categories[c.id]]))
  }

  /** Logs each category switched on or off since the last call. */
  private logCategoryChanges(): void {
    const now = this.categoryToggles()
    for (const c of SYNC_CATEGORIES) {
      if (now[c.id] !== this.loggedCategories[c.id]) this.log(now[c.id] ? `${c.name} turned on: it roams on this device` : `${c.name} turned off: it stays local on this device`)
    }
    this.loggedCategories = now
  }

  /** Settings that need a new engine when they change. */
  private storageFingerprintOf(): string {
    const s3 = this.roam.s3
    return JSON.stringify([this.roam.adapter, s3.region, s3.bucket, s3.prefix, s3.auth, s3.profile, s3.accessKeyId, s3.secretAccessKey, s3.endpoint])
  }

  private createStore(settings: StorageSettings = this.storageSettings()): S3Adapter {
    const s3 = settings.s3
    const compatible = settings.adapter === 's3-compatible'
    const byProfile = !compatible && s3.auth === 'profile'
    return new S3Adapter({
      region: s3.region || (byProfile ? listProfiles().find(p => p.name === s3.profile)?.region : '') || '',
      bucket: s3.bucket,
      prefix: s3.prefix,
      auth: byProfile
        ? { type: 'profile', profile: s3.profile }
        : { type: 'keys', accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey },
      endpoint: compatible ? s3.endpoint || undefined : undefined,
    })
  }

  /** Kept in localStorage, not config.yaml, so logging never fires config.changed$. */
  log(message: string, level: LogEntry['level'] = 'info'): void {
    // Re-read first: other windows write the same log.
    this.logs = [{ time: new Date().toISOString(), message, level }, ...loadLog()].slice(0, LOG_LIMIT)
    localStorage.setItem(LOG_KEY, JSON.stringify(this.logs))
  }

  clearLog(): void {
    localStorage.removeItem(LOG_KEY)
    this.log('Log cleared')
  }
}
