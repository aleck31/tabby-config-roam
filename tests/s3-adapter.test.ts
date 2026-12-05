import { S3Adapter } from '../src/adapters/s3.adapter'

/** S3Adapter over an in-memory bucket: just enough of GetObject and PutObject. */
function adapterWith(objects: Map<string, Buffer>): S3Adapter {
  const adapter = new S3Adapter({ region: 'us-east-1', bucket: 'b', prefix: 'roam/', auth: { type: 'keys', accessKeyId: 'x', secretAccessKey: 'y' } })
  const fail = (name: string, httpStatusCode: number): Error => Object.assign(new Error(name), { name, $metadata: { httpStatusCode } })
  ;(adapter as any).client = {
    send: async (cmd: any) => {
      const { Key, Body, IfNoneMatch } = cmd.input
      if (cmd.constructor.name === 'GetObjectCommand') {
        const body = objects.get(Key)
        if (!body) throw fail('NoSuchKey', 404)
        return { ETag: `"${body.length}"`, Body: { transformToByteArray: async () => body } }
      }
      if (IfNoneMatch === '*' && objects.has(Key)) throw fail('PreconditionFailed', 412)
      objects.set(Key, Buffer.from(Body))
      return { ETag: `"${objects.get(Key)!.length}"` }
    },
  }
  return adapter
}

const ours = Buffer.from(JSON.stringify({ format: 'tabby-config-roam', version: 2, id: 'd1', data: {} }))

describe('S3Adapter', () => {
  it('adopts the 0.5.0 config.json under the new name and keeps the old one', async () => {
    const objects = new Map([['roam/config.json', ours]])
    const res = await adapterWith(objects).get()
    expect(res.kind).toBe('ok')
    expect(objects.get('roam/roam-config.json')).toEqual(ours)
    expect(objects.has('roam/config.json')).toBe(true)
  })

  it('leaves another tool\'s config.json alone', async () => {
    const objects = new Map([['roam/config.json', Buffer.from('{"theme":"dark"}')]])
    expect((await adapterWith(objects).get()).kind).toBe('missing')
    expect(objects.has('roam/roam-config.json')).toBe(false)
  })
})
