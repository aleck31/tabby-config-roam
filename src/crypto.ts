import * as crypto from 'crypto'
import { promisify } from 'util'

const pbkdf2 = promisify(crypto.pbkdf2)
const IV_LENGTH = 12
const TAG_LENGTH = 16
const AAD = Buffer.from('tabby-config-roam:2')

export interface EncryptionParams {
  alg: 'aes-256-gcm'
  kdf: 'pbkdf2-sha256'
  iterations: number
  /** base64 */
  salt: string
}

export function newEncryptionParams(): EncryptionParams {
  return { alg: 'aes-256-gcm', kdf: 'pbkdf2-sha256', iterations: 600_000, salt: crypto.randomBytes(16).toString('base64') }
}

export function deriveKey(passphrase: string, params: EncryptionParams): Promise<Buffer> {
  if (params.alg !== 'aes-256-gcm' || params.kdf !== 'pbkdf2-sha256') {
    throw new Error(`Unsupported encryption ${params.alg}/${params.kdf}`)
  }
  return pbkdf2(passphrase, Buffer.from(params.salt, 'base64'), params.iterations, 32, 'sha256')
}

/** JSON-serialises `data` and encrypts it; returns base64 of iv | tag | ciphertext. */
export function encryptData(data: unknown, key: Buffer): string {
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(AAD)
  const ct = Buffer.concat([cipher.update(JSON.stringify(data), 'utf-8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64')
}

/** Throws when `key` is wrong or the payload was tampered with. */
export function decryptData(payload: string, key: Buffer): any {
  const buf = Buffer.from(payload, 'base64')
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, IV_LENGTH))
  decipher.setAAD(AAD)
  decipher.setAuthTag(buf.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH))
  const pt = Buffer.concat([decipher.update(buf.subarray(IV_LENGTH + TAG_LENGTH)), decipher.final()])
  return JSON.parse(pt.toString('utf-8'))
}
