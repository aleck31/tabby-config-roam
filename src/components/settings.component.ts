import { Component, HostBinding } from '@angular/core'
import { SettingsUi } from './shared'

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

/** The Config Roam settings page: header and tabs; each tab is its own component. */
@Component({
  selector: 'sync-settings',
  template: `
    <div class="form-group">
      <div class="d-flex justify-content-between align-items-center">
        <h3 class="mb-0">Config Roam</h3>
        <small *ngIf="ui.saved" class="text-success">✓ Saved</small>
      </div>
      <small class="text-muted">Your Tabby config lives in your cloud storage; every device reads and writes it there.</small>
    </div>

    <ul class="nav nav-tabs mb-3">
      <li class="nav-item"><a class="nav-link" [class.active]="activeTab === 'general'" (click)="activeTab = 'general'">GENERAL</a></li>
      <li class="nav-item"><a class="nav-link" [class.active]="activeTab === 'categories'" (click)="activeTab = 'categories'">CATEGORIES</a></li>
      <li class="nav-item"><a class="nav-link" [class.active]="activeTab === 'maintenance'" (click)="activeTab = 'maintenance'">MAINTENANCE</a></li>
      <li class="nav-item"><a class="nav-link" [class.active]="activeTab === 'logs'" (click)="activeTab = 'logs'">LOGS</a></li>
    </ul>

    <!-- Hidden rather than removed, so a tab keeps its state (e.g. an unapplied storage draft) while another is shown. -->
    <roam-general-tab [hidden]="activeTab !== 'general'"></roam-general-tab>
    <roam-categories-tab [hidden]="activeTab !== 'categories'"></roam-categories-tab>
    <roam-maintenance-tab [hidden]="activeTab !== 'maintenance'"></roam-maintenance-tab>
    <roam-logs-tab [hidden]="activeTab !== 'logs'"></roam-logs-tab>
  `,
  providers: [SettingsUi],
})
export class SyncSettingsComponent {
  activeTab = 'general'

  constructor(public ui: SettingsUi) {
    allowWideLogs()
  }

  @HostBinding('class.roam-wide') get wide(): boolean {
    return this.activeTab === 'logs'
  }
}
