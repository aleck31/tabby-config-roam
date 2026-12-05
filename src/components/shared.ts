import { Injectable } from '@angular/core'
import { ConfigService } from 'tabby-core'

export type Result = { success: boolean; message: string; warning?: boolean } | null

/** Theme-neutral contrast: Tabby themes draw inputs almost in the page colour. */
export const FORM_STYLES = `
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
`

/** Short local date and 24-hour time; entries from before ISO timestamps show as stored. */
export function logTime(time: string): string {
  const d = new Date(time)
  return isNaN(d.getTime()) ? time : d.toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
}

/** Compares dotted numeric versions; pre-release suffixes are ignored. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('-')[0].split('.').map(Number)
  const pb = b.split('-')[0].split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d) return Math.sign(d)
  }
  return 0
}

/** Shared by the tabs of one settings page: saving shows "✓ Saved" in its header. */
@Injectable()
export class SettingsUi {
  saved = false
  private timer: any = null

  constructor(private config: ConfigService) {}

  autoSave(): void {
    this.config.save()
    this.saved = true
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.saved = false, 2000)
  }
}
