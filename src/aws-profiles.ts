import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

export interface AwsProfile {
  name: string
  /** How the SDK will obtain credentials for it, for display. */
  kind: string
  region?: string
}

type Ini = Record<string, Record<string, string>>

function parseIni(text: string): Ini {
  const out: Ini = {}
  let section: Record<string, string> | null = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    const header = /^\[([^\]]+)\]$/.exec(line)
    if (header) {
      section = out[header[1].trim()] ??= {}
      continue
    }
    // Indented lines are sub-settings of the previous key (e.g. `s3 =` blocks).
    const kv = /^([^=]+?)\s*=\s*(.*)$/.exec(line)
    if (kv && section && !/^\s/.test(raw)) section[kv[1].trim()] = kv[2]
  }
  return out
}

function read(file: string): Ini {
  try {
    return parseIni(fs.readFileSync(file, 'utf-8'))
  } catch {
    return {}
  }
}

function kindOf(p: Record<string, string>): string {
  if (p.sso_session || p.sso_start_url) return 'SSO'
  if (p.credential_process) return 'credential process'
  if (p.role_arn) return p.web_identity_token_file ? 'web identity' : 'assume role'
  if (p.aws_access_key_id) return 'access keys'
  return 'no credentials'
}

/** Profiles from the shared AWS config and credentials files, `default` first. */
export function listProfiles(): AwsProfile[] {
  const home = os.homedir()
  const config = read(process.env.AWS_CONFIG_FILE || path.join(home, '.aws', 'config'))
  const credentials = read(process.env.AWS_SHARED_CREDENTIALS_FILE || path.join(home, '.aws', 'credentials'))
  const merged: Ini = {}
  for (const [section, values] of Object.entries(config)) {
    const name = section === 'default' ? 'default' : section.startsWith('profile ') ? section.slice(8).trim() : null
    if (name) merged[name] = { ...merged[name], ...values }
  }
  for (const [name, values] of Object.entries(credentials)) {
    merged[name] = { ...values, ...merged[name] }
  }
  return Object.entries(merged)
    .map(([name, values]) => ({ name, kind: kindOf(values), region: values.region }))
    .sort((a, b) => a.name === 'default' ? -1 : b.name === 'default' ? 1 : a.name.localeCompare(b.name))
}
