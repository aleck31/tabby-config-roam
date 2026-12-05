import { S3Adapter } from '../src/adapters/s3.adapter'

/** S3Adapter over an in-memory bucket: just enough of GetObject, PutObject and DeleteObject. */
function adapterWith(objects: Map<string, Buffer>, deleted: string[] = [], opts: { ignoreIfMatch?: boolean, noETag?: boolean } = {}): S3Adapter {
  const adapter = new S3Adapter({ region: 'us-east-1', bucket: 'b', prefix: 'roam/', auth: { type: 'keys', accessKeyId: 'x', secretAccessKey: 'y' } })
  const fail = (name: string, httpStatusCode: number): Error => Object.assign(new Error(name), { name, $metadata: { httpStatusCode } })
  ;(adapter as any).client = {
    send: async (cmd: any) => {
      const { Key, Body, IfNoneMatch, IfMatch } = cmd.input
      if (cmd.constructor.name === 'GetObjectCommand') {
        const body = objects.get(Key)
        if (!body) throw fail('NoSuchKey', 404)
        return { ...opts.noETag ? {} : { ETag: `"${body.length}"` }, Body: { transformToByteArray: async () => body } }
      }
      if (cmd.constructor.name === 'DeleteObjectCommand') {
        deleted.push(Key)
        objects.delete(Key)
        return {}
      }
      if (IfNoneMatch === '*' && objects.has(Key)) throw fail('PreconditionFailed', 412)
      if (IfMatch && !opts.ignoreIfMatch && IfMatch !== `"${objects.get(Key)?.length}"`) throw fail('PreconditionFailed', 412)
      objects.set(Key, Buffer.from(Body))
      return opts.noETag ? {} : { ETag: `"${objects.get(Key)!.length}"` }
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
    const adopted = JSON.parse(objects.get('roam/roam-config.json')!.toString())
    // Same content under a new id, so a 0.5.0 device's base from config.json is not applied to it.
    expect({ ...adopted, id: 'd1' }).toEqual(JSON.parse(ours.toString()))
    expect(adopted.id).not.toBe('d1')
    expect(objects.has('roam/config.json')).toBe(true)
  })

  it('deletes the legacy config.json before the current document, so a clear cannot re-adopt it', async () => {
    const objects = new Map([['roam/config.json', ours], ['roam/roam-config.json', ours]])
    const deleted: string[] = []
    await adapterWith(objects, deleted).deleteAll()
    expect(deleted.indexOf('roam/config.json')).toBeLessThan(deleted.indexOf('roam/roam-config.json'))
    expect(objects.size).toBe(0)
  })

  it('leaves another tool\'s config.json alone', async () => {
    const objects = new Map([['roam/config.json', Buffer.from('{"theme":"dark"}')]])
    expect((await adapterWith(objects).get()).kind).toBe('missing')
    expect(objects.has('roam/roam-config.json')).toBe(false)
  })

  it('detects a store that accepts If-Match but ignores it, before the first write', async () => {
    const objects = new Map([['roam/roam-config.json', ours]])
    const adapter = adapterWith(objects, [], { ignoreIfMatch: true })
    const res = await adapter.get()
    expect(adapter.conditionalWrites).toBe(true)
    await adapter.put(ours, { ifMatch: res.kind === 'ok' ? res.etag : '' })
    expect(adapter.conditionalWrites).toBe(false)
    expect([...objects.keys()].filter(k => k.includes('.roam-test-'))).toEqual([])
  })

  it('keeps conditional writes on a store that honours them, and drops them when the store returns no ETag', async () => {
    const honouring = adapterWith(new Map([['roam/roam-config.json', ours]]))
    const res = await honouring.get()
    await honouring.put(ours, { ifMatch: res.kind === 'ok' ? res.etag : '' })
    expect(honouring.conditionalWrites).toBe(true)
    const noETag = adapterWith(new Map([['roam/roam-config.json', ours]]), [], { noETag: true })
    const r2 = await noETag.get()
    await noETag.put(ours, { ifMatch: r2.kind === 'ok' ? r2.etag : '' })
    expect(noETag.conditionalWrites).toBe(false)
  })
})
