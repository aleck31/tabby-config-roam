import { randomBytes } from 'crypto'
import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand, PutObjectCommandInput } from '@aws-sdk/client-s3'
import { NodeHttpHandler } from '@smithy/node-http-handler'
import { fromIni } from '@aws-sdk/credential-provider-ini'
import { RoamStore, GetResult, PutCondition, PreconditionFailed } from './adapter.interface'

export type S3Auth =
  | { type: 'keys'; accessKeyId: string; secretAccessKey: string }
  | { type: 'profile'; profile: string }

export interface S3Config {
  region: string
  bucket: string
  prefix: string
  auth: S3Auth
  endpoint?: string
}

const DOC = 'roam-config.json'
/** 0.5.0's name for the document; copied to DOC once, then left for devices not yet upgraded. */
const LEGACY_DOC = 'config.json'
const README = 'README.txt'
const README_TEXT = [
  'This folder holds the Tabby config roamed by the tabby-config-roam plugin.',
  'roam-config.json is the shared config of every device that roams here; the plugin merges and rewrites it.',
  'Do not edit or delete files here by hand: use the plugin (Tabby → Settings → Config Roam).',
  '',
  'Plugin: https://www.npmjs.com/package/tabby-config-roam',
  'Source: https://github.com/aleck31/tabby-config-roam',
  '',
].join('\n')
const LEGACY_V04 = ['manifest.json', 'master.key', 'profiles.enc', 'vault.enc', 'appearance.enc', 'ssh.enc', 'app.enc']

function status(e: any): number | undefined {
  return e?.$metadata?.httpStatusCode
}

export class S3Adapter implements RoamStore {
  conditionalWrites = true
  private probed = false
  private client: S3Client
  private prefix: string

  constructor(private config: S3Config) {
    this.prefix = !config.prefix || config.prefix.endsWith('/') ? config.prefix || '' : `${config.prefix}/`
    const auth = config.auth
    this.client = new S3Client({
      region: config.region || 'us-east-1',
      // Re-read the shared files on each refresh so edits and new SSO logins apply without a restart.
      credentials: auth.type === 'keys'
        ? { accessKeyId: auth.accessKeyId, secretAccessKey: auth.secretAccessKey }
        : fromIni({ profile: auth.profile, ignoreCache: true }),
      followRegionRedirects: true,
      // A socket hung after sleep or a network change must not block the operation queue.
      requestHandler: new NodeHttpHandler({ connectionTimeout: 10_000, requestTimeout: 30_000 }),
      // Third-party S3 stores often reject the SDK's default flexible checksums.
      ...config.endpoint
        ? { endpoint: config.endpoint, forcePathStyle: true, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' }
        : {},
    })
  }

  private key(name: string): string {
    return this.prefix + name
  }

  private async send(command: any): Promise<any> {
    try {
      return await this.client.send(command)
    } catch (e: any) {
      if (this.config.auth.type === 'profile' && /command not found|ENOENT|is not recognized/i.test(e?.message ?? '')) {
        e.message += ' — use an absolute path for credential_process in your AWS config; Tabby may not see your shell PATH.'
      }
      throw e
    }
  }

  async get(ifNoneMatch?: string): Promise<GetResult> {
    const res = await this.getObject(DOC, ifNoneMatch)
    return res.kind === 'missing' && await this.adoptLegacy() ? this.getObject(DOC, ifNoneMatch) : res
  }

  /** Copies 0.5.0's config.json to the current name, only when it is this plugin's document. */
  private async adoptLegacy(): Promise<boolean> {
    const old = await this.getObject(LEGACY_DOC)
    if (old.kind !== 'ok') return false
    let env: Record<string, any>
    try {
      env = JSON.parse(old.body.toString('utf-8'))
      if (env?.format !== 'tabby-config-roam') return false
    } catch {
      return false
    }
    // A new id: devices still on 0.5.0 keep editing config.json, and their base from it must not apply to this copy.
    const adopted = Buffer.from(JSON.stringify({ ...env, id: randomBytes(8).toString('hex') }, null, 2), 'utf-8')
    try {
      await this.put(adopted, { ifNoneMatch: '*' })
    } catch (e) {
      // Another device copied it first.
      if (!(e instanceof PreconditionFailed)) throw e
    }
    return true
  }

  private async getObject(name: string, ifNoneMatch?: string): Promise<GetResult> {
    try {
      const r = await this.send(new GetObjectCommand({ Bucket: this.config.bucket, Key: this.key(name), IfNoneMatch: ifNoneMatch }))
      return { kind: 'ok', body: Buffer.from(await r.Body!.transformToByteArray()), etag: r.ETag ?? '' }
    } catch (e: any) {
      if (status(e) === 304) return { kind: 'not-modified' }
      if (e.name === 'NoSuchKey' || status(e) === 404) return { kind: 'missing' }
      if (status(e) === 403) {
        e.message = `Access denied reading ${this.key(name)}. The identity needs s3:GetObject on ${this.config.bucket}/${this.prefix}* and s3:ListBucket on ${this.config.bucket} (without ListBucket, S3 answers 403 for a config that does not exist yet).`
      }
      throw e
    }
  }

  async put(body: Buffer, condition: PutCondition): Promise<string> {
    if (!this.probed) {
      this.probed = true
      // Best effort: a failed probe (e.g. no s3:DeleteObject) leaves the assumption, and Test Connection reports why.
      try {
        if (!(await this.probeWrite()).conditional) this.conditionalWrites = false
      } catch {}
    }
    // Without an ETag there is nothing to match against, so this write cannot be conditional.
    if ('ifMatch' in condition && !condition.ifMatch) this.conditionalWrites = false
    const input: PutObjectCommandInput = {
      Bucket: this.config.bucket,
      Key: this.key(DOC),
      Body: body,
      ContentType: 'application/json',
      CacheControl: 'no-cache',
    }
    if (this.conditionalWrites) {
      if ('ifMatch' in condition) {
        if (condition.ifMatch) input.IfMatch = condition.ifMatch
      } else {
        input.IfNoneMatch = '*'
      }
    }
    try {
      const r = await this.send(new PutObjectCommand(input))
      return r.ETag ?? ''
    } catch (e: any) {
      if (status(e) === 412 || status(e) === 409) throw new PreconditionFailed()
      if (this.conditionalWrites && (status(e) === 501 || e.name === 'NotImplemented')) {
        this.conditionalWrites = false
        return this.put(body, condition)
      }
      throw e
    }
  }

  async writeReadme(): Promise<void> {
    await this.send(new PutObjectCommand({ Bucket: this.config.bucket, Key: this.key(README), Body: README_TEXT, ContentType: 'text/plain; charset=utf-8' }))
  }

  async deleteAll(): Promise<void> {
    // Legacy first: a device polling between the deletes would otherwise adopt the stale config.json again.
    for (const name of [LEGACY_DOC, ...LEGACY_V04, DOC, README]) {
      await this.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: this.key(name) }))
    }
  }

  /** Creates, re-writes and deletes a random object; reports whether `If-None-Match` and `If-Match` are both honoured. */
  async probeWrite(): Promise<{ conditional: boolean }> {
    const Key = this.key(`.roam-test-${randomBytes(6).toString('hex')}`)
    const put = (condition: Partial<PutObjectCommandInput>): Promise<any> => this.send(new PutObjectCommand({
      Bucket: this.config.bucket, Key, Body: 'tabby-config-roam connection test', ...condition,
    }))
    // Some stores accept a conditional write and ignore the condition; only a write that must fail tells.
    const refused = async (condition: Partial<PutObjectCommandInput>): Promise<boolean> => {
      try {
        await put(condition)
        return false
      } catch (e: any) {
        if (status(e) === 412 || status(e) === 409) return true
        if (status(e) === 501 || e.name === 'NotImplemented') return false
        throw e
      }
    }
    let conditional = true
    try {
      await put({ IfNoneMatch: '*' })
    } catch (e: any) {
      if (status(e) === 403) e.message = `Access denied writing. The identity needs s3:PutObject on ${this.config.bucket}/${this.prefix}*.`
      if (status(e) !== 501 && e.name !== 'NotImplemented') throw e
      conditional = false
      await put({})
    }
    let failure: any = null
    if (conditional) {
      try {
        conditional = await refused({ IfNoneMatch: '*' }) && await refused({ IfMatch: '"tabby-config-roam-mismatch"' })
      } catch (e: any) {
        failure = e
      }
    }
    try {
      await this.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key }))
    } catch (e: any) {
      e.message = `Writing works but deleting was refused (${e.message}). Clear Cloud Data needs s3:DeleteObject; remove ${Key} by hand.`
      throw e
    }
    if (failure) throw failure
    return { conditional }
  }
}
