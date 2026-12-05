import { Component } from '@angular/core'
import { RoamService } from '../roam.service'
import { logTime } from './shared'

@Component({
  selector: 'roam-logs-tab',
  template: `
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
  `,
})
export class LogsTabComponent {
  logTime = logTime

  constructor(public roam: RoamService) {}
}
