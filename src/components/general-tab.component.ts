import { Component, OnDestroy } from '@angular/core'
import { Subscription } from 'rxjs'
import { ConfigService } from 'tabby-core'
import { RoamService, MIN_INTERVAL_SECONDS, TestStep, BACKOFF_MINUTES } from '../roam.service'
import { StorageSettings, storageChanged } from '../storage-settings'
import { AwsProfile, listProfiles } from '../aws-profiles'
import { STORAGE_PROVIDERS } from '../providers'
import { FORM_STYLES, Result, SettingsUi, logTime } from './shared'

type EncryptionMode = 'local' | 'checking' | 'locked' | 'decide' | 'encrypted' | 'plain'

@Component({
  selector: 'roam-general-tab',
  template: `
      <div class="d-flex align-items-center p-2 mb-2" style="gap: 0.75rem; border-radius: 5px; background: rgba(127,127,127,0.12);">
        <span [style.background]="statusView().color" style="width: 9px; height: 9px; border-radius: 50%; flex: none;"></span>
        <div style="flex: 1;">
          <strong>{{ statusView().title }}</strong><br>
          <small class="text-muted">{{ statusView().detail }}</small>
        </div>
        <button class="btn btn-primary" (click)="doSyncNow()" [disabled]="!canSyncNow()">Sync Now</button>
      </div>
      <small *ngIf="syncError" class="text-danger d-block mb-2">{{ syncError }}</small>
    <div *ngIf="roam.view.status === 'unencrypted'" class="form-group d-flex align-items-center flex-wrap" style="gap: 0.5rem;">
      <button class="btn btn-warning text-nowrap" (click)="doUnencrypted('accept')" [disabled]="busy">Accept</button>
      <button class="btn btn-primary text-nowrap" (click)="doUnencrypted('reencrypt')" [disabled]="busy || !hasStoredPassphrase()">Re-encrypt</button>
      <small *ngIf="unencryptedResult" [class.text-success]="unencryptedResult.success" [class.text-danger]="!unencryptedResult.success">{{ unencryptedResult.message }}</small>
    </div>

      <div class="form-group d-flex align-items-center" style="gap: 1rem;">
        <label class="mb-0">
          <input type="checkbox" [(ngModel)]="config.store.configRoam.enabled" (ngModelChange)="onToggle()" [disabled]="!roam.isConfigured()">
          Enable Roaming
        </label>
        <div *ngIf="config.store.configRoam.enabled" class="d-flex align-items-center" style="gap: 0.5rem;">
          <small class="text-muted">Check cloud every</small>
          <input type="number" class="form-control" style="width: 80px;" [min]="minInterval"
                 [(ngModel)]="config.store.configRoam.syncIntervalSeconds" (ngModelChange)="ui.autoSave()">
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
          <small *ngIf="!hasStoredPassphrase() && !roam.configEncrypted()" class="text-warning">🔓 No passphrase. Set one before enabling roaming to keep the cloud config encrypted from the first upload.</small>
          <small *ngIf="!hasStoredPassphrase() && roam.configEncrypted()" class="text-warning">🔓 {{ fileOnlyHint }}</small>
        </div>
        <div *ngSwitchCase="'checking'" class="form-group"><small class="text-muted">Checking the cloud config…</small></div>
        <div *ngSwitchCase="'decide'" class="form-group"><small class="text-warning">Choose Accept or Re-encrypt above first.</small></div>
        <div *ngSwitchCase="'locked'" class="form-group"><small class="text-warning">🔐 The cloud config is encrypted. Enter its passphrase to roam on this device.</small></div>
        <div *ngSwitchCase="'encrypted'" class="form-group"><small class="text-success">🔒 The cloud config is encrypted with your passphrase.</small></div>
        <div *ngSwitchCase="'plain'" class="form-group"><small class="text-warning">🔓 {{ roam.configEncrypted() ? fileOnlyHint : 'The cloud config is not encrypted: anyone with access to the storage can read it.' }}</small></div>
      </ng-container>

      <div class="form-group row" *ngIf="encryptionMode() !== 'checking' && encryptionMode() !== 'decide'">
        <div class="col-6">
          <label>{{ encryptionMode() === 'encrypted' ? 'New Passphrase' : 'Passphrase' }}</label>
          <div class="input-with-icon">
            <input [type]="showPassphrase ? 'text' : 'password'" class="form-control" [(ngModel)]="passphraseInput" placeholder="At least 8 characters">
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
  `,
  styles: [FORM_STYLES],
})
export class GeneralTabComponent implements OnDestroy {
  minInterval = MIN_INTERVAL_SECONDS
  testing = false
  testSteps: TestStep[] = []
  syncError = ''

  stepIcon = { ok: '✓', warn: '!', error: '✗', skipped: '–' }

  passphraseInput = ''
  showPassphrase = false
  showSecretKey = false
  busy = false
  encryptionResult: Result = null
  unencryptedResult: Result = null
  /** Tabby's "Encrypt config file" covers the local file only. */
  fileOnlyHint = 'Tabby encrypts only the local file; the cloud copy is plaintext. Set a passphrase to encrypt it.'
  profiles: AwsProfile[] = []
  providers = STORAGE_PROVIDERS
  /** Storage settings being edited; they reach the config only on Apply. */
  draft: StorageSettings
  applying = false
  storageResult: Result = null
  private draftBase: string
  private configSub: Subscription

  constructor(
    public config: ConfigService,
    public roam: RoamService,
    public ui: SettingsUi,
  ) {
    this.loadProfiles()
    this.draft = this.roam.storageSettings()
    this.draftBase = JSON.stringify(this.draft)
    // Settings applied elsewhere (another window, Import) replace a draft the user has not touched.
    this.configSub = this.config.changed$.subscribe(() => {
      if (JSON.stringify(this.draft) === this.draftBase) this.discardStorage()
    })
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
        const change = e.lastChange ? ` · cloud last changed by ${e.lastChange.updatedBy} at ${logTime(e.lastChange.updatedAt)}` : ''
        const checked = e.lastCheckedAt ? new Date(e.lastCheckedAt).toLocaleTimeString(undefined, { hourCycle: 'h23' }) : ''
        return { color: '#3fb950', title: 'In sync', detail: `Last checked ${checked}${change}` }
      }
      case 'offline':
        return { color: '#e06c70', title: e.pending ? `Offline · ${e.pending} change(s) waiting` : 'Offline', detail: `${e.message} · ${this.retryText()}` }
      case 'locked':
        return { color: '#e5a34b', title: 'Passphrase needed', detail: e.message }
      case 'waiting':
        return { color: '#e5a34b', title: 'Waiting for the vault', detail: e.message }
      case 'unencrypted':
        return { color: '#e5a34b', title: 'Cloud config no longer encrypted', detail: e.message }
      case 'error':
        return { color: '#e06c70', title: 'Sync error', detail: `${e.message} · ${this.retryText()}` }
      default:
        return { color: '#4ba3ff', title: 'Syncing…', detail: '' }
    }
  }

  /** Failing checks back off to every few minutes until one succeeds; Sync Now always tries at once. */
  private retryText(): string {
    return this.roam.view.backoff ? `retrying every ${BACKOFF_MINUTES} min` : `retrying every ${this.roam.intervalSeconds()} s`
  }

  canSyncNow(): boolean {
    const e = this.roam.view
    return !!this.config.store.configRoam.enabled && e.running && !['syncing', 'idle', 'locked', 'waiting', 'unencrypted'].includes(e.status)
  }

  doSyncNow(): void {
    this.syncError = ''
    this.roam.syncNow().catch((e: any) => this.syncError = e?.message || String(e))
  }

  encryptionMode(): EncryptionMode {
    const e = this.roam.view
    if (!e.running) return 'local'
    if (e.status === 'locked') return 'locked'
    if (e.status === 'unencrypted') return 'decide'
    if (e.cloudEncrypted === null) return 'checking'
    return e.cloudEncrypted ? 'encrypted' : 'plain'
  }

  hasStoredPassphrase(): boolean {
    return !!this.config.store.configRoam.encryptionPassphrase
  }

  onToggle(): void {
    this.ui.autoSave()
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
    // Applies when a passphrase is set or changed; existing ones are left alone.
    if (p.length < 8) return 'Passphrase must be at least 8 characters.'
    if (!/^[\x20-\x7E]+$/.test(p)) return 'Passphrase must contain only ASCII letters, digits, symbols or spaces.'
    return null
  }

  async doUnencrypted(action: 'accept' | 'reencrypt'): Promise<void> {
    const question = action === 'accept'
      ? 'Accept the unencrypted cloud config? Do this only if you removed encryption on another device; this device\'s passphrase is cleared.'
      : 'Overwrite the cloud config with this device\'s settings, encrypted with this device\'s passphrase?'
    if (!window.confirm(question)) return
    this.busy = true
    this.unencryptedResult = null
    try {
      if (action === 'accept') await this.roam.acceptUnencrypted()
      else await this.roam.reencrypt()
      this.unencryptedResult = null
    } catch (e: any) {
      this.unencryptedResult = { success: false, message: e?.message || String(e) }
    } finally {
      this.busy = false
    }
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
}
