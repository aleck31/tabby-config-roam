export type GetResult =
  | { kind: 'ok'; body: Buffer; etag: string }
  | { kind: 'not-modified' }
  | { kind: 'missing' }

export type PutCondition = { ifMatch: string } | { ifNoneMatch: '*' }

/** The cloud document changed since the ETag the write was based on. */
export class PreconditionFailed extends Error {
  constructor() {
    super('Cloud config changed during the write')
  }
}

/** Storage for the single cloud document of one prefix. */
export interface RoamStore {
  /** False once the store rejected conditional writes; writes then fall back to last-writer-wins. */
  readonly conditionalWrites: boolean
  get(ifNoneMatch?: string): Promise<GetResult>
  /** Returns the new ETag; throws PreconditionFailed when the condition does not hold. */
  put(body: Buffer, condition: PutCondition): Promise<string>
  /** Explains the folder to people browsing the storage; written once, when the cloud config is created. */
  writeReadme(): Promise<void>
  /** Deletes every object this plugin writes under the prefix, including v0.4 files. */
  deleteAll(): Promise<void>
}
