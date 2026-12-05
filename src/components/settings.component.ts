import { Component, HostBinding, OnDestroy } from '@angular/core'
import { Subscription } from 'rxjs'
import { ConfigService } from 'tabby-core'
import { RoamService, MIN_INTERVAL_SECONDS, TestStep, BACKOFF_MINUTES } from '../roam.service'
import { StorageSettings, storageChanged } from '../storage-settings'
import { SYNC_CATEGORIES } from '../categories'
import { AwsProfile, listProfiles } from '../aws-profiles'
import { STORAGE_PROVIDERS } from '../providers'

declare const PLUGIN_VERSION: string

type Result = { success: boolean; message: string } | null

/**
 * Tabby caps every plugin settings page at 600 px (settings-tab-body). Log lines read better wider, so this page alone
 * widens the cap to 900 px while the Logs tab is open; forms keep Tabby's width.
 */
function allowWideLogs(): void {
  const id = 'tabby-config-roam-wide'
  if (document.getElementById(id)) return
  const style = document.createElement('style')
  style.id = id
  style.textContent = 'settings-tab-body:has(> sync-settings.roam-wide) { max-width: 900px; }'
  document.head.appendChild(style)
}

/** Compares dotted numeric versions; pre-release suffixes are ignored. */
function compareVersions(a: string, b: string): number {
  const pa = a.split('-')[0].split('.').map(Number)
  const pb = b.split('-')[0].split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d) return Math.sign(d)
  }
  return 0
}
type EncryptionMode = 'local' | 'checking' | 'locked' | 'encrypted' | 'plain'

@Component({
  selector: 'sync-settings',
  template: `
    <div class="form-group">
      <div class="d-flex justify-content-between align-items-center">
        <h3 class="mb-0">Config Roam</h3>
        <small *ngIf="autoSaved" class="text-success">✓ Saved</small>
      </div>
      <small class="text-muted">Your Tabby config lives in your cloud storage; every device reads and writes it there.</small>
    </div>

    <ul class="nav nav-tabs mb-3">
      <li class="nav-item"><a class="nav-link" [class.active]="activeTab === 'general'" (click)="activeTab = 'general'">GENERAL</a></li>
      <li class="nav-item"><a class="nav-link" [class.active]="activeTab === 'categories'" (click)="activeTab = 'categories'">CATEGORIES</a></li>
      <li class="nav-item"><a class="nav-link" [class.active]="activeTab === 'maintenance'" (click)="activeTab = 'maintenance'">MAINTENANCE</a></li>
      <li class="nav-item"><a class="nav-link" [class.active]="activeTab === 'logs'" (click)="activeTab = 'logs'">LOGS</a></li>
    </ul>

    <!-- GENERAL -->
    <div *ngIf="activeTab === 'general'">
      <div class="d-flex align-items-center p-2 mb-2" style="gap: 0.75rem; border-radius: 5px; background: rgba(127,127,127,0.12);">
        <span [style.background]="statusView().color" style="width: 9px; height: 9px; border-radius: 50%; flex: none;"></span>
        <div style="flex: 1;">
          <strong>{{ statusView().title }}</strong><br>
          <small class="text-muted">{{ statusView().detail }}</small>
        </div>
        <button class="btn btn-primary" (click)="doSyncNow()" [disabled]="!canSyncNow()">Sync Now</button>
      </div>
      <small *ngIf="syncError" class="text-danger d-block mb-2">{{ syncError }}</small>

      <div class="form-group d-flex align-items-center" style="gap: 1rem;">
        <label class="mb-0">
          <input type="checkbox" [(ngModel)]="config.store.configRoam.enabled" (ngModelChange)="onToggle()" [disabled]="!roam.isConfigured()">
          Enable Roaming
        </label>
        <div *ngIf="config.store.configRoam.enabled" class="d-flex align-items-center" style="gap: 0.5rem;">
          <small class="text-muted">Check cloud every</small>
          <input type="number" class="form-control" style="width: 80px;" [min]="minInterval"
                 [(ngModel)]="config.store.configRoam.syncIntervalSeconds" (ngModelChange)="autoSave()">
          <small class="text-muted">s</small>
          <small *ngIf="config.store.configRoam.syncIntervalSeconds < minInterval" class="text-warning">minimum {{ minInterval }} s</small>
        </div>
      </div>
      <small class="text-muted d-block mb-3">
        When on, this device takes its config from the cloud and writes every change back. The first time, cloud settings replace this device's; settings that exist only here are added to the cloud.
      </small>

      <h5>Storage Provider</h5>
      <div class="form-group row">
        <div class="col-6">
          <select class="form-control" [(ngModel)]="draft.adapter">
            <option *ngFor="let p of providers" [value]="p.id" [disabled]="p.comingSoon">{{ p.label }}{{ p.comingSoon ? ' — coming soon' : '' }}</option>
          </select>
        </div>
      </div>

      <ng-container *ngIf="isS3Provider()">
      <div class="form-group row" *ngIf="isCompatible()">
        <div class="col-6">
          <label>Endpoint</label>
          <input type="text" class="form-control" [(ngModel)]="draft.s3.endpoint" placeholder="https://<account-id>.r2.cloudflarestorage.com">
        </div>
        <div class="col-6">
          <label>Region <small class="text-muted">(optional)</small></label>
          <input type="text" class="form-control" [(ngModel)]="draft.s3.region" placeholder="us-east-1">
        </div>
      </div>
      <div class="form-group row" *ngIf="!isCompatible()">
        <div class="col-6">
          <label>Region</label>
          <input type="text" class="form-control" [(ngModel)]="draft.s3.region" [placeholder]="regionPlaceholder()">
        </div>
      </div>
      <div class="form-group row">
        <div class="col-6">
          <label>Bucket</label>
          <input type="text" class="form-control" [(ngModel)]="draft.s3.bucket" placeholder="my-tabby-config">
        </div>
        <div class="col-6">
          <label>Prefix</label>
          <input type="text" class="form-control" [(ngModel)]="draft.s3.prefix" placeholder="tabby-config-roam/">
        </div>
      </div>

      <ng-container *ngIf="!isCompatible()">
        <label class="mt-2">Credentials</label>
        <div class="form-group d-flex align-items-center" style="gap: 1rem;">
          <label class="mb-0"><input type="radio" name="roam-auth" value="keys" [(ngModel)]="draft.s3.auth"> Access keys</label>
          <label class="mb-0"><input type="radio" name="roam-auth" value="profile" [(ngModel)]="draft.s3.auth" (ngModelChange)="onAuthChange()"> AWS profile</label>
        </div>
      </ng-container>
      <div class="form-group row" *ngIf="isCompatible() || draft.s3.auth !== 'profile'">
        <div class="col-6">
          <label>Access Key ID</label>
          <input type="text" class="form-control" [(ngModel)]="draft.s3.accessKeyId">
        </div>
        <div class="col-6">
          <label>Secret Access Key</label>
          <div class="input-with-icon">
            <input [type]="showSecretKey ? 'text' : 'password'" class="form-control"
                   [(ngModel)]="draft.s3.secretAccessKey">
            <button type="button" class="icon-btn" (click)="showSecretKey = !showSecretKey" [title]="showSecretKey ? 'Hide' : 'Show'">
              <i class="fas fa-fw" [class.fa-eye]="!showSecretKey" [class.fa-eye-slash]="showSecretKey"></i>
            </button>
          </div>
        </div>
      </div>
      <div *ngIf="!isCompatible() && draft.s3.auth === 'profile'">
        <div class="form-group row">
          <div class="col-6">
            <label>Profile</label>
            <div class="beside-icon">
              <select class="form-control" [(ngModel)]="draft.s3.profile">
                <option value="" disabled>{{ profiles.length ? 'Choose a profile' : 'No profiles in ~/.aws' }}</option>
                <option *ngFor="let p of profileOptions()" [value]="p.name">{{ p.name }} — {{ p.kind }}</option>
              </select>
              <button type="button" class="icon-btn" (click)="loadProfiles()" title="Reload profiles"><i class="fas fa-fw fa-sync"></i></button>
            </div>
          </div>
        </div>
        <small class="text-muted d-block mb-2">Profiles from ~/.aws: SSO, credential_process (e.g. IAM Roles Anywhere), assume-role or keys.</small>
      </div>
      <small *ngIf="isCompatible()" class="text-muted d-block mb-2">Safe concurrent edits need a store with conditional writes (If-Match), such as MinIO or Cloudflare R2; without them, simultaneous edits on two devices fall back to last-writer-wins.</small>
      <div class="form-group d-flex align-items-center flex-wrap" style="gap: 0.5rem;">
        <button class="btn btn-info text-nowrap" (click)="doTest()" [disabled]="testing">{{ testing ? 'Testing...' : 'Test Connection' }}</button>
        <button class="btn btn-primary text-nowrap" (click)="doApplyStorage()" [disabled]="!storageDirty() || applying">{{ applying ? 'Applying...' : 'Apply' }}</button>
        <button class="btn btn-secondary text-nowrap" (click)="discardStorage()" [disabled]="!storageDirty() || applying">Discard</button>
        <small *ngIf="storageDirty()" class="text-warning">Not applied yet: roaming still uses the previous settings.</small>
        <small *ngIf="storageResult" [class.text-success]="storageResult.success" [class.text-danger]="!storageResult.success">{{ storageResult.message }}</small>
      </div>
      <div *ngIf="testSteps.length" class="form-group ps-2" style="border-left: 2px solid rgba(127,127,127,0.35);">
        <div *ngFor="let step of testSteps" class="d-flex" style="gap: 0.5rem;">
          <span [class.text-success]="step.state === 'ok'" [class.text-warning]="step.state === 'warn'" [class.text-danger]="step.state === 'error'" [class.text-muted]="step.state === 'skipped'">{{ stepIcon[step.state] }}</span>
          <span [class.text-muted]="step.state === 'skipped'"><strong>{{ step.label }}</strong> — {{ step.detail }}</span>
        </div>
      </div>
      </ng-container>

      <hr>
      <h5>Encryption</h5>
      <ng-container [ngSwitch]="encryptionMode()">
        <div *ngSwitchCase="'local'" class="form-group">
          <small *ngIf="hasStoredPassphrase()" class="text-success">🔒 Passphrase saved on this device. The cloud config is encrypted with it once roaming starts.</small>
          <small *ngIf="!hasStoredPassphrase()" class="text-warning">🔓 No passphrase. Set one before enabling roaming to keep the cloud config encrypted from the first upload.</small>
        </div>
        <div *ngSwitchCase="'checking'" class="form-group"><small class="text-muted">Checking the cloud config…</small></div>
        <div *ngSwitchCase="'locked'" class="form-group"><small class="text-warning">🔐 The cloud config is encrypted. Enter its passphrase to roam on this device.</small></div>
        <div *ngSwitchCase="'encrypted'" class="form-group"><small class="text-success">🔒 The cloud config is encrypted with your passphrase.</small></div>
        <div *ngSwitchCase="'plain'" class="form-group"><small class="text-warning">🔓 The cloud config is not encrypted: anyone with access to the storage can read it.</small></div>
      </ng-container>

      <div class="form-group row" *ngIf="encryptionMode() !== 'checking'">
        <div class="col-6">
          <label>{{ encryptionMode() === 'encrypted' ? 'New Passphrase' : 'Passphrase' }}</label>
          <div class="input-with-icon">
            <input [type]="showPassphrase ? 'text' : 'password'" class="form-control" [(ngModel)]="passphraseInput" placeholder="At least 6 characters">
            <button type="button" class="icon-btn" (click)="showPassphrase = !showPassphrase" [title]="showPassphrase ? 'Hide' : 'Show'">
              <i class="fas fa-fw" [class.fa-eye]="!showPassphrase" [class.fa-eye-slash]="showPassphrase"></i>
            </button>
          </div>
        </div>
      </div>
      <div class="form-group d-flex align-items-center mt-2" style="gap: 0.5rem;" [ngSwitch]="encryptionMode()">
        <ng-container *ngSwitchCase="'local'">
          <button class="btn btn-warning" (click)="doEncryption('save')" [disabled]="busy || !passphraseInput">Save Passphrase</button>
          <button *ngIf="hasStoredPassphrase()" class="btn btn-outline-danger" (click)="doEncryption('clear')" [disabled]="busy">Clear Passphrase</button>
        </ng-container>
        <button *ngSwitchCase="'locked'" class="btn btn-primary" (click)="doEncryption('unlock')" [disabled]="busy || !passphraseInput">{{ busy ? 'Unlocking...' : 'Unlock' }}</button>
        <ng-container *ngSwitchCase="'encrypted'">
          <button class="btn btn-warning" (click)="doEncryption('change')" [disabled]="busy || !passphraseInput">{{ busy ? 'Applying...' : 'Change Passphrase' }}</button>
          <button class="btn btn-outline-danger" (click)="doEncryption('remove')" [disabled]="busy">Remove Encryption</button>
        </ng-container>
        <button *ngSwitchCase="'plain'" class="btn btn-warning" (click)="doEncryption('encrypt')" [disabled]="busy || !passphraseInput">{{ busy ? 'Encrypting...' : 'Encrypt' }}</button>
        <span *ngIf="encryptionResult" [class.text-success]="encryptionResult.success" [class.text-danger]="!encryptionResult.success">{{ encryptionResult.message }}</span>
      </div>
    </div>

    <!-- CATEGORIES -->
    <div *ngIf="activeTab === 'categories'">
      <p class="text-muted">Choose what roams on <strong>this device</strong>. A category you turn off stays local here: it is neither taken from nor sent to the cloud, and other devices keep roaming it.</p>
      <div class="form-group" *ngFor="let cat of categories" style="margin-bottom: 0.75rem;">
        <label *ngIf="!vaultBlocked(cat.id)" style="display: flex; align-items: center; gap: 0.5rem;">
          <input type="checkbox" [(ngModel)]="config.store.configRoam.categories[cat.id]" (ngModelChange)="autoSave()">
          <span><strong>{{ cat.name }}</strong> — {{ cat.label }}</span>
        </label>
        <label *ngIf="vaultBlocked(cat.id)" class="text-muted" style="display: flex; align-items: center; gap: 0.5rem;">
          <input type="checkbox" [checked]="false" disabled>
          <span><strong>{{ cat.name }}</strong> — {{ cat.label }}</span>
        </label>
        <small *ngIf="vaultBlocked(cat.id)" class="text-muted d-block" style="margin-left: 1.5rem;">Not available while Tabby's “Encrypt config file” is on.</small>
        <small *ngIf="cat.id === 'vault' && !vaultBlocked(cat.id) && roam.view.vaultHeld" class="text-warning d-block" style="margin-left: 1.5rem;">This device has its own vault, different from the cloud one, so it is kept here. To use the cloud vault, turn off this device's vault in Settings → Vault; its secrets will be replaced.</small>
      </div>
      <div class="p-2 mb-2" style="border-radius: 5px; background: rgba(127,127,127,0.12);">
        <small>Per operating system: <strong>hotkeys</strong>, <strong>terminal font</strong>, <strong>default profile</strong> and <strong>local shell profiles</strong> roam only between devices on the same OS (this device: {{ roam.platformLabel }}).</small>
      </div>
      <div *ngIf="!roam.configEncrypted()" class="p-2 mb-2" style="border-radius: 5px; background: rgba(127,127,127,0.12);">
        <small>Tip: with Vault roaming, add SSH private keys with <strong>Add a private key → Vault</strong> so one entry works on every device; key files on disk have different paths on each machine.</small>
      </div>
      <small class="text-muted">Never roamed: Electron flags, hacks, the “Encrypt config file” setting and this plugin's own settings.</small>
    </div>

    <!-- MAINTENANCE -->
    <div *ngIf="activeTab === 'maintenance'">
      <h5>Plugin Info</h5>
      <div class="form-group row">
        <div class="col-6">
          <label>Device name</label>
          <input type="text" class="form-control" [(ngModel)]="config.store.configRoam.deviceName" [placeholder]="roam.hostname" (ngModelChange)="autoSave()">
        </div>
      </div>
      <div class="form-group">
        <small class="text-muted">Shown on other devices as “last change by …”; defaults to the hostname. Version v{{ version }}</small>
      </div>
      <div class="form-group">
        <button class="btn btn-info" (click)="doCheckUpdate()" [disabled]="checkingUpdate">{{ checkingUpdate ? 'Checking...' : 'Check for Update' }}</button>
        <span *ngIf="updateResult" class="ms-2" [class.text-success]="!updateResult.hasUpdate" [class.text-info]="updateResult.hasUpdate">{{ updateResult.message }}</span>
      </div>

      <hr>
      <h5>Export / Import</h5>
      <p><small>Plugin settings — storage provider, credentials or AWS profile name, passphrase, categories — as a JSON file, to set up another device. It holds secrets in plain text: keep it out of the roaming storage.</small></p>
      <div class="form-group d-flex align-items-center" style="gap: 0.5rem;">
        <button class="btn btn-primary" (click)="doExport()">Export Config</button>
        <button class="btn btn-warning" (click)="doImport()">Import Config</button>
        <span *ngIf="importResult" [class.text-success]="importResult.success" [class.text-danger]="!importResult.success">{{ importResult.message }}</span>
      </div>

      <hr>
      <h5>Clear Cloud Data</h5>
      <p><small>Deletes this plugin's files under the prefix and turns roaming off on this device. Local config is untouched; devices still roaming upload theirs again on their next check.</small></p>
      <div class="form-group d-flex align-items-center" style="gap: 0.5rem;">
        <button class="btn btn-danger" (click)="doClearCloud()" [disabled]="clearingCloud || !roam.isConfigured()">{{ clearingCloud ? 'Clearing...' : 'Clear Cloud Data' }}</button>
        <span *ngIf="clearResult" [class.text-success]="clearResult.success" [class.text-danger]="!clearResult.success">{{ clearResult.message }}</span>
      </div>
    </div>

    <!-- LOGS -->
    <div *ngIf="activeTab === 'logs'">
      <div class="d-flex align-items-center justify-content-between">
        <h5 class="mb-0">Activity</h5>
        <button class="btn btn-secondary" (click)="roam.clearLog()" [disabled]="!roam.logs.length">Clear Log</button>
      </div>
      <small class="text-muted d-block mb-2">Uploads, changes taken from the cloud and errors on this device; the last 200 are kept across restarts.</small>
      <div *ngIf="!roam.logs.length" class="text-muted">Nothing synced yet. Uploads, changes from the cloud and errors will appear here.</div>
      <div style="font-family: monospace; font-size: 12px;">
        <div *ngFor="let log of roam.logs" [class.text-danger]="log.level === 'error'" [class.text-success]="log.level === 'success'">
          <span class="text-muted">{{ logTime(log.time) }}</span>&nbsp;{{ log.message }}
        </div>
      </div>
    </div>
  `,
  // Theme-neutral contrast: Tabby themes draw inputs almost in the page colour.
  styles: [`
    .form-control { background-color: rgba(127, 127, 127, 0.14); border: 1px solid rgba(127, 127, 127, 0.5); }
    .form-control:focus { background-color: rgba(127, 127, 127, 0.2); border-color: var(--bs-primary, #2f7ff0); box-shadow: none; }
    .form-control::placeholder { opacity: 0.45; }
    .icon-btn { background: none; border: none; padding: 0.25rem; color: inherit; opacity: 0.6; line-height: 1; }
    .icon-btn:hover { opacity: 1; }
    .input-with-icon { position: relative; }
    .input-with-icon .form-control { padding-right: 2.5rem; }
    .input-with-icon .icon-btn { position: absolute; top: 50%; right: 0.5rem; transform: translateY(-50%); }
    /* Icon just outside the field, so the field keeps the column width */
    .beside-icon { position: relative; }
    .beside-icon .icon-btn { position: absolute; top: 50%; left: 100%; margin-left: 0.5rem; transform: translateY(-50%); }
  `],
})
export class SyncSettingsComponent implements OnDestroy {
  activeTab = 'general'
  version = PLUGIN_VERSION
  categories = SYNC_CATEGORIES
  minInterval = MIN_INTERVAL_SECONDS
  autoSaved = false
  testing = false
  testSteps: TestStep[] = []
  syncError = ''
  stepIcon = { ok: '✓', warn: '!', error: '✗', skipped: '–' }
  passphraseInput = ''
  showPassphrase = false
  showSecretKey = false
  busy = false
  encryptionResult: Result = null
  checkingUpdate = false
  updateResult: { hasUpdate: boolean; message: string } | null = null
  importResult: Result = null
  clearingCloud = false
  clearResult: Result = null
  profiles: AwsProfile[] = []
  providers = STORAGE_PROVIDERS
  private savedTimer: any = null

  /** Storage settings being edited; they reach the config only on Apply. */
  draft: StorageSettings
  applying = false
  storageResult: Result = null
  private draftBase: string
  private configSub: Subscription

  constructor(
    public config: ConfigService,
    public roam: RoamService,
  ) {
    allowWideLogs()
    this.loadProfiles()
    this.draft = this.roam.storageSettings()
    this.draftBase = JSON.stringify(this.draft)
    // Settings applied elsewhere (another window, Import) replace a draft the user has not touched.
    this.configSub = this.config.changed$.subscribe(() => {
      if (JSON.stringify(this.draft) === this.draftBase) this.discardStorage()
    })
  }

  @HostBinding('class.roam-wide') get wide(): boolean {
    return this.activeTab === 'logs'
  }

  ngOnDestroy(): void {
    this.configSub.unsubscribe()
  }

  storageDirty(): boolean {
    return storageChanged(this.draft, this.roam.storageSettings())
  }

  async doApplyStorage(): Promise<void> {
    this.applying = true
    this.storageResult = null
    try {
      await this.roam.applyStorage(this.draft)
      this.draft = this.roam.storageSettings()
      this.draftBase = JSON.stringify(this.draft)
      this.storageResult = { success: true, message: this.config.store.configRoam.enabled ? 'Applied; roaming continues with the new settings.' : 'Applied.' }
    } catch (e: any) {
      this.storageResult = { success: false, message: e.message || 'Failed to apply' }
    } finally {
      this.applying = false
    }
  }

  discardStorage(): void {
    this.draft = this.roam.storageSettings()
    this.draftBase = JSON.stringify(this.draft)
    this.testSteps = []
    this.storageResult = null
  }

  loadProfiles(): void {
    this.profiles = listProfiles()
  }

  /** Found profiles, plus the saved one if it is missing on this device (e.g. after an import). */
  profileOptions(): AwsProfile[] {
    const saved = this.draft.s3.profile
    return saved && !this.profiles.some(p => p.name === saved)
      ? [...this.profiles, { name: saved, kind: 'not found on this device' }]
      : this.profiles
  }

  regionPlaceholder(): string {
    const s3 = this.draft.s3
    const fromProfile = s3.auth === 'profile' ? this.profiles.find(p => p.name === s3.profile)?.region : undefined
    return fromProfile ? `${fromProfile} (from profile)` : 'us-east-1'
  }

  vaultBlocked(categoryId: string): boolean {
    return categoryId === 'vault' && this.roam.configEncrypted()
  }

  isS3Provider(): boolean {
    return ['s3', 's3-compatible'].includes(this.draft.adapter)
  }

  isCompatible(): boolean {
    return this.draft.adapter === 's3-compatible'
  }

  onAuthChange(): void {
    this.loadProfiles()
  }

  statusView(): { color: string; title: string; detail: string } {
    const e = this.roam.view
    if (!this.roam.isConfigured()) return { color: '#6b7080', title: 'Not set up', detail: 'Fill in the storage settings below, then enable roaming.' }
    if (!this.config.store.configRoam.enabled) return { color: '#6b7080', title: 'Roaming is off', detail: 'This device uses its local config only.' }
    if (!e.running) return { color: '#4ba3ff', title: 'Starting…', detail: '' }
    switch (e.status) {
      case 'synced': {
        const change = e.lastChange ? ` · cloud last changed by ${e.lastChange.updatedBy} at ${this.logTime(e.lastChange.updatedAt)}` : ''
        const checked = e.lastCheckedAt ? new Date(e.lastCheckedAt).toLocaleTimeString(undefined, { hourCycle: 'h23' }) : ''
        return { color: '#3fb950', title: 'In sync', detail: `Last checked ${checked}${change}` }
      }
      case 'offline':
        return { color: '#e06c70', title: e.pending ? `Offline · ${e.pending} change(s) waiting` : 'Offline', detail: `${e.message} · ${this.retryText()}` }
      case 'locked':
        return { color: '#e5a34b', title: 'Passphrase needed', detail: e.message }
      case 'waiting':
        return { color: '#e5a34b', title: 'Waiting for the vault', detail: e.message }
      case 'error':
        return { color: '#e06c70', title: 'Sync error', detail: `${e.message} · ${this.retryText()}` }
      default:
        return { color: '#4ba3ff', title: 'Syncing…', detail: '' }
    }
  }

  /** Entries from before ISO timestamps show as stored. */
  logTime(time: string): string {
    const d = new Date(time)
    return isNaN(d.getTime()) ? time : d.toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
  }

  /** Failing checks back off to every few minutes until one succeeds; Sync Now always tries at once. */
  private retryText(): string {
    return this.roam.view.backoff ? `retrying every ${BACKOFF_MINUTES} min` : `retrying every ${this.roam.intervalSeconds()} s`
  }

  canSyncNow(): boolean {
    const e = this.roam.view
    return !!this.config.store.configRoam.enabled && e.running && !['syncing', 'idle', 'locked', 'waiting'].includes(e.status)
  }

  doSyncNow(): void {
    this.syncError = ''
    this.roam.syncNow().catch((e: any) => this.syncError = e?.message || String(e))
  }

  encryptionMode(): EncryptionMode {
    const e = this.roam.view
    if (!e.running) return 'local'
    if (e.status === 'locked') return 'locked'
    if (e.cloudEncrypted === null) return 'checking'
    return e.cloudEncrypted ? 'encrypted' : 'plain'
  }

  hasStoredPassphrase(): boolean {
    return !!this.config.store.configRoam.encryptionPassphrase
  }

  autoSave(): void {
    this.config.save()
    this.autoSaved = true
    clearTimeout(this.savedTimer)
    this.savedTimer = setTimeout(() => this.autoSaved = false, 2000)
  }

  onToggle(): void {
    this.autoSave()
    if (this.config.store.configRoam.enabled) this.roam.start()
    else this.roam.stop('Roaming turned off')
  }

  async doTest(): Promise<void> {
    this.testing = true
    this.testSteps = []
    this.testSteps = await this.roam.testConnection(this.draft)
    this.testing = false
  }

  private passphraseProblem(p: string): string | null {
    if (p.length < 6) return 'Passphrase must be at least 6 characters.'
    if (!/^[\x20-\x7E]+$/.test(p)) return 'Passphrase must contain only ASCII letters, digits, symbols or spaces.'
    return null
  }

  async doEncryption(action: 'save' | 'clear' | 'unlock' | 'change' | 'remove' | 'encrypt'): Promise<void> {
    const p = this.passphraseInput
    this.encryptionResult = null
    if (['save', 'change', 'encrypt'].includes(action)) {
      const problem = this.passphraseProblem(p)
      if (problem) {
        this.encryptionResult = { success: false, message: problem }
        return
      }
    }
    if (action === 'remove' && !window.confirm('Remove encryption? The cloud config will be stored in plaintext and other devices continue without a passphrase.')) return

    this.busy = true
    try {
      let message: string
      if (action === 'save' || action === 'clear') {
        this.config.store.configRoam.encryptionPassphrase = action === 'save' ? p : ''
        await this.config.save()
        message = action === 'save' ? 'Passphrase saved.' : 'Passphrase cleared.'
      } else if (action === 'unlock') {
        await this.roam.unlock(p)
        message = 'Unlocked. This device now roams the cloud config.'
      } else {
        await this.roam.setEncryption(action === 'remove' ? '' : p)
        message = action === 'remove'
          ? 'Encryption removed. The cloud config is plaintext.'
          : action === 'change'
            ? 'Passphrase changed. Other devices will ask for the new one on their next check.'
            : 'The cloud config is now encrypted.'
      }
      this.passphraseInput = ''
      this.encryptionResult = { success: true, message }
    } catch (e: any) {
      this.encryptionResult = { success: false, message: e.message || 'Failed' }
    } finally {
      this.busy = false
    }
  }

  async doCheckUpdate(): Promise<void> {
    this.checkingUpdate = true
    this.updateResult = null
    try {
      const res = await fetch('https://registry.npmjs.org/tabby-config-roam/latest')
      const latest: string = (await res.json()).version
      const order = compareVersions(latest, this.version)
      this.updateResult = order > 0
        ? { hasUpdate: true, message: `New version available: v${latest}` }
        : { hasUpdate: false, message: order < 0 ? `v${this.version} is newer than the published v${latest}.` : 'You are on the latest version.' }
    } catch {
      this.updateResult = { hasUpdate: false, message: 'Failed to check for updates.' }
    } finally {
      this.checkingUpdate = false
    }
  }

  doExport(): void {
    const blob = new Blob([JSON.stringify(this.config.store.configRoam, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'tabby-config-roam.json'
    a.click()
    URL.revokeObjectURL(url)
  }

  doImport(): void {
    if (!window.confirm('Import overwrites this device\'s Config Roam settings (S3 credentials, passphrase, categories). Your Tabby config is not changed by the import itself. Continue?')) return
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json'
    input.onchange = () => {
      const file = input.files?.[0]
      if (!file) return
      const reader = new FileReader()
      reader.onload = async () => {
        try {
          const imported = JSON.parse(reader.result as string)
          if (!imported || typeof imported !== 'object') throw new Error('Invalid format')
          const target = this.config.store.configRoam
          // Allowlist: unknown keys in the file are ignored.
          for (const k of ['enabled', 'adapter', 'syncIntervalSeconds', 'encryptionPassphrase']) {
            if (imported[k] !== undefined) target[k] = imported[k]
          }
          // 0.4 exports say "s3" for any S3 store; a custom endpoint there means S3-compatible.
          if ((imported.adapter ?? 's3') === 's3' && imported.s3?.endpoint) target.adapter = 's3-compatible'
          if (imported.s3 && typeof imported.s3 === 'object') Object.assign(target.s3, imported.s3)
          if (imported.categories && typeof imported.categories === 'object') Object.assign(target.categories, imported.categories)
          await this.config.save()
          if (target.enabled) this.roam.start()
          else this.roam.stop()
          this.importResult = { success: true, message: target.enabled ? 'Imported. Roaming started.' : 'Imported.' }
        } catch (e: any) {
          this.importResult = { success: false, message: e.message || 'Failed to import' }
        }
      }
      reader.readAsText(file)
    }
    input.click()
  }

  async doClearCloud(): Promise<void> {
    const s3 = this.config.store.configRoam.s3
    if (!window.confirm(`Delete the Config Roam files under ${s3.bucket}/${s3.prefix}? Roaming is turned off on this device.`)) return
    this.clearingCloud = true
    this.clearResult = null
    try {
      await this.roam.clearCloud()
      this.clearResult = { success: true, message: 'Cloud data cleared; roaming is off on this device.' }
    } catch (e: any) {
      this.clearResult = { success: false, message: e.message || 'Failed to clear cloud data' }
    } finally {
      this.clearingCloud = false
    }
  }
}
