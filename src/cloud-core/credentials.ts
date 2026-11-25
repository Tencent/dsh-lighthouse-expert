export interface CloudCredentials {
  secretId: string
  secretKey: string
  token?: string
  expiresAt?: number
}

export interface CredentialProvider {
  resolve(): Promise<CloudCredentials>
}

export class OAuthCredentialProvider implements CredentialProvider {
  private cached?: CloudCredentials
  private pending?: Promise<CloudCredentials>
  private generation = 0

  constructor(private readonly exchange: () => Promise<CloudCredentials>) {}

  clear(): void {
    this.generation++
    this.cached = undefined
    this.pending = undefined
  }

  resolve(): Promise<CloudCredentials> {
    if (this.cached && this.cached.expiresAt! > Date.now() + 60000) return Promise.resolve(this.cached)
    if (this.pending) return this.pending
    const generation = this.generation
    const pending = this.exchange().then(value => {
      if (generation !== this.generation) throw new Error('CREDENTIALS_CHANGED')
      if (!value.secretId || !value.secretKey || !value.token || !Number.isFinite(value.expiresAt)
          || value.expiresAt! <= Date.now() + 60000) throw new Error('TEMPORARY_CREDENTIALS_INVALID')
      this.cached = { secretId: value.secretId, secretKey: value.secretKey, token: value.token, expiresAt: value.expiresAt }
      return this.cached
    }).finally(() => {
      if (this.pending === pending) this.pending = undefined
    })
    this.pending = pending
    return pending
  }
}
