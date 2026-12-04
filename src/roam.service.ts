import { Injectable } from '@angular/core'
import { ConfigService, NotificationsService, VaultService } from 'tabby-core'
import { debounceTime } from 'rxjs/operators'
import * as os from 'os'
import * as yaml from 'js-yaml'
import { S3Adapter } from './adapters/s3.adapter'
import { listProfiles } from './aws-profiles'
import { SYNC_CATEGORIES } from './categories'
import { RoamEngine, describeCloudDocument } from './engine'
import { LocalStorageState } from './state'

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

@Injectable({ providedIn: 'root' })
export class RoamService {
  engine: RoamEngine | null = null
  /** Storage settings changed while roaming; roaming waits for Sync Now so half-typed settings never get a cloud config. */
  paused = false
  logs: LogEntry[] = loadLog()
  readonly hostname = os.hostname()
  readonly platformLabel = ({ darwin: 'macOS', win32: 'Windows', linux: 'Linux' } as Record<string, string>)[process.platform] ?? process.platform

  private timer: any = null
  private storageFingerprint = ''
  private runningInterval = 0
  private onFocus = (): void => {
    const last = this.engine?.lastCheckedAt?.getTime() ?? 0
    if (Date.now() - last > MIN_INTERVAL_SECONDS * 1000) this.engine?.reconcile()
  }

  constructor(
    private config: ConfigService,
    private notifications: NotificationsService,
    private vault: VaultService,
  ) {
    this.config.ready$.subscribe(() => {
      this.normalizeProvider()
      if (this.roam.enabled) this.start()
    })
    this.config.changed$.pipe(debounceTime(2000)).subscribe(() => this.onConfigChanged())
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

  isConfigured(): boolean {
    const s3 = this.roam.s3
    const keys = !!(s3.accessKeyId && s3.secretAccessKey)
    switch (this.roam.adapter) {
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

  /** (Re)creates the engine from the current settings and runs a first reconcile. */
  start(): void {
    const wasRunning = !!this.engine
    this.stop()
    this.paused = false
    if (!this.isConfigured()) return
    const s3 = this.roam.s3
    this.storageFingerprint = this.storageFingerprintOf()
    this.runningInterval = this.intervalSeconds()
    const scope = [this.roam.adapter === 's3-compatible' ? s3.endpoint : 'aws', s3.bucket, s3.prefix].join('|')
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
      localWritable: () => !this.configEncrypted() || this.vault.isOpen(),
      log: (m, l) => this.log(m, l),
      notify: m => this.notifications.info(m),
    })
    this.timer = setInterval(() => this.engine?.reconcile(), this.intervalSeconds() * 1000)
    window.addEventListener('focus', this.onFocus)
    if (!wasRunning) this.log(`Roaming started; checking the cloud every ${this.intervalSeconds()} s`)
    this.engine.reconcile()
  }

  /** `reason` is logged when roaming was running, e.g. when the user turns it off. */
  stop(reason?: string): void {
    if (reason && this.engine) this.log(reason)
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    window.removeEventListener('focus', this.onFocus)
    this.engine = null
  }

  /** Runs the storage operations roaming uses, step by step, leaving nothing behind. */
  async testConnection(): Promise<TestStep[]> {
    if (!this.isConfigured()) return [{ label: 'Settings', state: 'error', detail: 'Fill in the storage settings and credentials first.' }]
    const store = this.createStore()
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
    if (!this.isConfigured()) throw new Error('S3 storage is not configured')
    // Stop first so no reconcile queued after the deletion re-uploads this device's config.
    const engine = this.engine
    this.stop('Roaming turned off')
    this.roam.enabled = false
    await this.config.save()
    if (engine) {
      await engine.clearCloud()
    } else {
      await this.createStore().deleteAll()
      this.log('Cloud data cleared', 'success')
    }
  }

  /** Continues after a pause for changed storage settings, with the settings as they are now. */
  resume(): void {
    this.start()
  }

  private onConfigChanged(): void {
    if (!this.roam.enabled) {
      this.paused = false
      if (this.engine) this.stop('Roaming turned off')
    } else if (this.paused) {
      // Waits for Sync Now.
    } else if (!this.engine) {
      this.start()
    } else if (this.storageFingerprint !== this.storageFingerprintOf()) {
      this.stop()
      this.paused = true
      this.log('Storage settings changed; roaming paused until you click Sync Now')
    } else if (this.runningInterval !== this.intervalSeconds()) {
      this.start()
    } else {
      this.engine.reconcile()
    }
  }

  /** Settings that need a new engine when they change. */
  private storageFingerprintOf(): string {
    const s3 = this.roam.s3
    return JSON.stringify([this.roam.adapter, s3.region, s3.bucket, s3.prefix, s3.auth, s3.profile, s3.accessKeyId, s3.secretAccessKey, s3.endpoint])
  }

  private createStore(): S3Adapter {
    const s3 = this.roam.s3
    const compatible = this.roam.adapter === 's3-compatible'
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
    this.logs = [{ time: new Date().toISOString(), message, level }, ...this.logs].slice(0, LOG_LIMIT)
    localStorage.setItem(LOG_KEY, JSON.stringify(this.logs))
  }

  clearLog(): void {
    this.logs = []
    localStorage.removeItem(LOG_KEY)
  }
}
