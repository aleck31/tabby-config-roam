import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { listProfiles } from '../src/aws-profiles'

describe('listProfiles', () => {
  it('reads profiles from both shared files and skips sso-session sections', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roam-aws-'))
    fs.writeFileSync(path.join(dir, 'config'), [
      '[default]', 'region = us-west-2',
      '[profile me]', 'sso_session = me', 'region = ap-southeast-1',
      '[sso-session me]', 'sso_start_url = https://example.awsapps.com/start',
      '[profile ra]', 'credential_process = /usr/local/bin/aws_signing_helper credential-process',
      '[profile s3x]', 's3 =', '  max_concurrent_requests = 5',
    ].join('\n'))
    fs.writeFileSync(path.join(dir, 'credentials'), '[keys]\naws_access_key_id = AKIDEXAMPLE\naws_secret_access_key = x\n')
    process.env.AWS_CONFIG_FILE = path.join(dir, 'config')
    process.env.AWS_SHARED_CREDENTIALS_FILE = path.join(dir, 'credentials')
    try {
      expect(listProfiles()).toEqual([
        { name: 'default', kind: 'no credentials', region: 'us-west-2' },
        { name: 'keys', kind: 'access keys', region: undefined },
        { name: 'me', kind: 'SSO', region: 'ap-southeast-1' },
        { name: 'ra', kind: 'credential process', region: undefined },
        { name: 's3x', kind: 'no credentials', region: undefined },
      ])
    } finally {
      delete process.env.AWS_CONFIG_FILE
      delete process.env.AWS_SHARED_CREDENTIALS_FILE
      fs.rmSync(dir, { recursive: true })
    }
  })
})
