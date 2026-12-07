import { describe, expect, it } from 'vitest'
import { createServerDraft, draftToInput } from '../../../src/renderer/src/components/sideBar/remote/serverDraft'

const saved = {
  id: 'srv-1',
  name: 'Docs',
  host: 'docs.example.com',
  port: 2222,
  username: 'alice',
  authMethod: 'password' as const,
  privateKeyPath: '',
  agentSocketPath: '',
  defaultDirectory: '~/notes',
  jumpServerId: 'bastion',
  hasPassword: true,
  hasPassphrase: false
}

describe('remote server form draft', () => {
  it('starts a new server with defaults and no secrets', () => {
    expect(createServerDraft(null)).toMatchObject({ id: '', port: 22, authMethod: 'password', jumpServerId: null })
  })

  it('keeps stored secrets when their fields stay empty', () => {
    const input = draftToInput({ ...createServerDraft(saved), name: ' Docs 2 ' })
    expect(input).toMatchObject({ id: 'srv-1', name: 'Docs 2', port: 2222, jumpServerId: 'bastion' })
    expect(input.secrets).toEqual({ password: undefined, passphrase: undefined })
  })

  it('replaces a typed secret and clears a forgotten one', () => {
    const draft = { ...createServerDraft(saved), password: 'new', forgetPassphrase: true }
    expect(draftToInput(draft).secrets).toEqual({ password: 'new', passphrase: '' })
    expect(draftToInput({ ...draft, forgetPassword: true }).secrets?.password).toBe('')
  })

  it('treats an empty jump host selection as a direct connection', () => {
    expect(draftToInput({ ...createServerDraft(saved), jumpServerId: '' }).jumpServerId).toBeNull()
  })
})
