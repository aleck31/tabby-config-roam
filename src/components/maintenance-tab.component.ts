import { Component } from '@angular/core'
import { ConfigService } from 'tabby-core'
import { RoamService } from '../roam.service'
import { FORM_STYLES, Result, SettingsUi, compareVersions } from './shared'

declare const PLUGIN_VERSION: string

@Component({
  selector: 'roam-maintenance-tab',
  template: `
      <h5>Plugin Info</h5>
      <div class="form-group row">
        <div class="col-6">
          <label>Device name</label>
          <input type="text" class="form-control" [(ngModel)]="config.store.configRoam.deviceName" [placeholder]="roam.hostname" (ngModelChange)="ui.autoSave()">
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
  `,
  styles: [FORM_STYLES],
})
export class MaintenanceTabComponent {
  version = PLUGIN_VERSION
  checkingUpdate = false
  updateResult: { hasUpdate: boolean; message: string } | null = null
  importResult: Result = null
  clearingCloud = false
  clearResult: Result = null

  constructor(
    public config: ConfigService,
    public roam: RoamService,
    public ui: SettingsUi,
  ) {}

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
