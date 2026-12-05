import { NgModule } from '@angular/core'
import { CommonModule } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { ConfigProvider } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'
import { SyncConfigProvider } from './config'
import { SyncSettingsTabProvider } from './settings.tab'
import { SyncSettingsComponent } from './components/settings.component'
import { GeneralTabComponent } from './components/general-tab.component'
import { CategoriesTabComponent } from './components/categories-tab.component'
import { MaintenanceTabComponent } from './components/maintenance-tab.component'
import { LogsTabComponent } from './components/logs-tab.component'
import { RoamService } from './roam.service'

@NgModule({
  imports: [CommonModule, FormsModule],
  declarations: [SyncSettingsComponent, GeneralTabComponent, CategoriesTabComponent, MaintenanceTabComponent, LogsTabComponent],
  providers: [
    { provide: ConfigProvider, useClass: SyncConfigProvider, multi: true },
    { provide: SettingsTabProvider, useClass: SyncSettingsTabProvider, multi: true },
  ],
})
export default class TabbySyncModule {
  // Injecting the service here starts roaming at app launch, not when settings open.
  constructor(_roam: RoamService) {}
}
