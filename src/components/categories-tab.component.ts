import { Component } from '@angular/core'
import { ConfigService } from 'tabby-core'
import { RoamService } from '../roam.service'
import { SYNC_CATEGORIES } from '../categories'
import { FORM_STYLES, SettingsUi } from './shared'

@Component({
  selector: 'roam-categories-tab',
  template: `
      <p class="text-muted">Choose what roams on <strong>this device</strong>. A category you turn off stays local here: it is neither taken from nor sent to the cloud, and other devices keep roaming it.</p>
      <div class="form-group" *ngFor="let cat of categories" style="margin-bottom: 0.75rem;">
        <label *ngIf="!vaultBlocked(cat.id)" style="display: flex; align-items: center; gap: 0.5rem;">
          <input type="checkbox" [(ngModel)]="config.store.configRoam.categories[cat.id]" (ngModelChange)="ui.autoSave()">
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
        <small>Per operating system: <strong>hotkeys</strong>, the <strong>terminal font</strong> and <strong>SSH agent</strong> settings roam only between devices on the same OS (this device: {{ roam.platformLabel }}). <strong>Local shell and serial profiles</strong>, the <strong>default profile</strong> and saved layouts with those tabs stay on this device.</small>
      </div>
      <div *ngIf="!roam.configEncrypted()" class="p-2 mb-2" style="border-radius: 5px; background: rgba(127,127,127,0.12);">
        <small>Tip: with Vault roaming, add SSH private keys with <strong>Add a private key → Vault</strong> so one entry works on every device; key files on disk have different paths on each machine.</small>
      </div>
      <small class="text-muted">Never roamed: Electron flags, hacks, disabled plugins, the “Encrypt config file” setting and this plugin's own settings.</small>
  `,
  styles: [FORM_STYLES],
})
export class CategoriesTabComponent {
  categories = SYNC_CATEGORIES

  constructor(
    public config: ConfigService,
    public roam: RoamService,
    public ui: SettingsUi,
  ) {}

  vaultBlocked(categoryId: string): boolean {
    return categoryId === 'vault' && this.roam.configEncrypted()
  }
}
