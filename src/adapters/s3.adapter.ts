import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand, PutObjectCommandInput } from '@aws-sdk/client-s3'
import { NodeHttpHandler } from '@smithy/node-http-handler'
import { RoamStore, GetResult, PutCondition, PreconditionFailed } from './adapter.interface'

export interface S3Config {
  region: string
  bucket: string
  prefix: string
  accessKeyId: string
  secretAccessKey: string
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
    this.client = new S3Client({
      region: config.region || 'us-east-1',
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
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

  async get(ifNoneMatch?: string): Promise<GetResult> {
    try {
      const r = await this.client.send(new GetObjectCommand({ Bucket: this.config.bucket, Key: this.key(DOC), IfNoneMatch: ifNoneMatch }))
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
      const r = await this.client.send(new PutObjectCommand(input))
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
      await this.client.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: this.key(name) }))
    }
  }

  async test(): Promise<void> {
    await this.client.send(new PutObjectCommand({
      Bucket: this.config.bucket,
      Key: this.key(README),
      Body: 'This prefix holds the Tabby config roamed by tabby-config-roam (config.json). Do not edit it by hand.\n',
      ContentType: 'text/plain',
    }))
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.config.bucket, Key: this.key(DOC) }))
    } catch (e: any) {
      if (status(e) !== 404 && e.name !== 'NotFound') throw e
    }
  }
}
