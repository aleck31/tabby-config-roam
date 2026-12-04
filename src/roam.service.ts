import { Injectable } from '@angular/core'
import { ConfigService, NotificationsService } from 'tabby-core'
import { debounceTime } from 'rxjs/operators'
import * as os from 'os'
import * as yaml from 'js-yaml'
import { S3Adapter } from './adapters/s3.adapter'
import { listProfiles } from './aws-profiles'
import { RoamEngine, RoamState, StateStore } from './engine'

export interface LogEntry {
  time: string
  message: string
  level: 'info' | 'success' | 'error'
}

export const MIN_INTERVAL_SECONDS = 10
export const DEFAULT_INTERVAL_SECONDS = 30

/** Per-scope agreement state, kept out of config.yaml so saving it never fires config.changed$. */
class LocalStorageState implements StateStore {
  constructor(private key: string) {}

  load(): RoamState | null {
    try {
      return JSON.parse(localStorage.getItem(this.key) ?? 'null')
    } catch {
      return null
    }
  }

  save(state: RoamState | null): void {
    if (state) localStorage.setItem(this.key, JSON.stringify(state))
    else localStorage.removeItem(this.key)
  }
}

@Injectable({ providedIn: 'root' })
export class RoamService {
  engine: RoamEngine | null = null
  logs: LogEntry[] = []
  readonly hostname = os.hostname()

  private timer: any = null
  private fingerprint = ''
  private onFocus = (): void => {
    const last = this.engine?.lastCheckedAt?.getTime() ?? 0
    if (Date.now() - last > MIN_INTERVAL_SECONDS * 1000) this.engine?.reconcile()
  }

  constructor(
    private config: ConfigService,
    private notifications: NotificationsService,
  ) {
    this.config.ready$.subscribe(() => {
      if (this.roam.enabled) this.start()
    })
    this.config.changed$.pipe(debounceTime(2000)).subscribe(() => this.onConfigChanged())
  }

  private get roam(): any {
    return this.config.store.configRoam
  }

  isConfigured(): boolean {
    const s3 = this.roam.s3
    return !!s3.bucket && (s3.auth === 'profile' ? !!s3.profile : !!(s3.accessKeyId && s3.secretAccessKey))
  }

  intervalSeconds(): number {
    return Math.max(MIN_INTERVAL_SECONDS, Number(this.roam.syncIntervalSeconds) || DEFAULT_INTERVAL_SECONDS)
  }

  /** (Re)creates the engine from the current settings and runs a first reconcile. */
  start(): void {
    this.stop()
    if (!this.isConfigured()) return
    const s3 = this.roam.s3
    this.fingerprint = this.fingerprintOf()
    const scope = [s3.endpoint || 'aws', s3.bucket, s3.prefix].join('|')
    this.engine = new RoamEngine(this.createStore(), new LocalStorageState(`tabby-config-roam:state:${scope}`), {
      hostname: this.hostname,
      readLocal: () => (yaml.load(this.config.readRaw()) as Record<string, any>) ?? {},
      writeLocal: cfg => this.config.writeRaw(yaml.dump(cfg)),
      categories: () => this.roam.categories,
      passphrase: () => this.roam.encryptionPassphrase || '',
      storePassphrase: p => {
        this.roam.encryptionPassphrase = p
        this.config.save()
      },
      log: (m, l) => this.log(m, l),
      notify: m => this.notifications.info(m),
    })
    this.timer = setInterval(() => this.engine?.reconcile(), this.intervalSeconds() * 1000)
    window.addEventListener('focus', this.onFocus)
    this.engine.reconcile()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    window.removeEventListener('focus', this.onFocus)
    this.engine = null
  }

  async testConnection(): Promise<{ success: boolean; message: string }> {
    if (!this.isConfigured()) return { success: false, message: 'Fill in the bucket and credentials first.' }
    try {
      await this.createStore().test()
      return { success: true, message: 'Connection works: write and read verified.' }
    } catch (e: any) {
      return { success: false, message: e.message || 'Connection failed' }
    }
  }

  /** Deletes the plugin's cloud files and turns roaming off on this device. */
  async clearCloud(): Promise<void> {
    if (!this.isConfigured()) throw new Error('S3 storage is not configured')
    // Stop first so no reconcile queued after the deletion re-uploads this device's config.
    const engine = this.engine
    this.stop()
    this.roam.enabled = false
    await this.config.save()
    if (engine) {
      await engine.clearCloud()
    } else {
      await this.createStore().deleteAll()
      this.log('Cloud data cleared', 'success')
    }
  }

  private onConfigChanged(): void {
    if (!this.roam.enabled) {
      if (this.engine) this.stop()
    } else if (!this.engine || this.fingerprint !== this.fingerprintOf()) {
      this.start()
    } else {
      this.engine.reconcile()
    }
  }

  /** Settings that require a new engine (storage, credentials) or timer when they change. */
  private fingerprintOf(): string {
    const s3 = this.roam.s3
    return JSON.stringify([s3.region, s3.bucket, s3.prefix, s3.auth, s3.profile, s3.accessKeyId, s3.secretAccessKey, s3.endpoint, this.intervalSeconds()])
  }

  private createStore(): S3Adapter {
    const s3 = this.roam.s3
    const byProfile = s3.auth === 'profile'
    return new S3Adapter({
      region: s3.region || (byProfile ? listProfiles().find(p => p.name === s3.profile)?.region : '') || '',
      bucket: s3.bucket,
      prefix: s3.prefix,
      auth: byProfile
        ? { type: 'profile', profile: s3.profile }
        : { type: 'keys', accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey },
      endpoint: s3.endpoint || undefined,
    })
  }

  log(message: string, level: LogEntry['level'] = 'info'): void {
    this.logs.unshift({ time: new Date().toLocaleTimeString(), message, level })
    if (this.logs.length > 100) this.logs.pop()
  }
}
