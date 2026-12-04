import { deriveKey, encryptData, decryptData, EncryptionParams } from '../src/crypto'

const params: EncryptionParams = { alg: 'aes-256-gcm', kdf: 'pbkdf2-sha256', iterations: 1000, salt: 'c2FsdHNhbHRzYWx0c2FsdA==' }

describe('crypto', () => {
  it('round-trips data with the right passphrase', async () => {
    const key = await deriveKey('my cat has 3 legs', params)
    const data = { profiles: [{ id: 'p1', name: 'prod' }] }
    expect(decryptData(encryptData(data, key), key)).toEqual(data)
  })

  it('rejects the wrong passphrase', async () => {
    const payload = encryptData({ a: 1 }, await deriveKey('right passphrase', params))
    const wrong = await deriveKey('wrong passphrase', params)
    expect(() => decryptData(payload, wrong)).toThrow()
  })
})
