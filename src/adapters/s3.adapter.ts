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

const DOC = 'config.json'
const README = 'README.txt'
const LEGACY_V04 = ['manifest.json', 'master.key', 'profiles.enc', 'vault.enc', 'appearance.enc', 'ssh.enc', 'app.enc']

function status(e: any): number | undefined {
  return e?.$metadata?.httpStatusCode
}

export class S3Adapter implements RoamStore {
  conditionalWrites = true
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
      requestHandler: new NodeHttpHandler(),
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
    try {
      const r = await this.send(new GetObjectCommand({ Bucket: this.config.bucket, Key: this.key(DOC), IfNoneMatch: ifNoneMatch }))
      return { kind: 'ok', body: Buffer.from(await r.Body!.transformToByteArray()), etag: r.ETag ?? '' }
    } catch (e: any) {
      if (status(e) === 304) return { kind: 'not-modified' }
      if (e.name === 'NoSuchKey' || status(e) === 404) return { kind: 'missing' }
      throw e
    }
  }

  async put(body: Buffer, condition: PutCondition): Promise<string> {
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

  async deleteAll(): Promise<void> {
    for (const name of [DOC, README, ...LEGACY_V04]) {
      await this.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: this.key(name) }))
    }
  }

  async test(): Promise<void> {
    await this.send(new PutObjectCommand({
      Bucket: this.config.bucket,
      Key: this.key(README),
      Body: 'This prefix holds the Tabby config roamed by tabby-config-roam (config.json). Do not edit it by hand.\n',
      ContentType: 'text/plain',
    }))
    try {
      await this.send(new HeadObjectCommand({ Bucket: this.config.bucket, Key: this.key(DOC) }))
    } catch (e: any) {
      if (status(e) !== 404 && e.name !== 'NotFound') throw e
    }
  }
}
