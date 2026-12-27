import { createClient } from '@aws-amplifygen3/backend-client-js'
import type { Rpc } from './api'

declare const __BACKEND_URL__: string
declare const __BACKEND_KEY__: string
export const configured = Boolean(__BACKEND_URL__ && __BACKEND_KEY__)

let client: ReturnType<typeof createClient<any>> | undefined
export const backend = () => (client ??= createClient<any>(__BACKEND_URL__, __BACKEND_KEY__))

export const cloudRpc: Rpc = async (name, args) => {
  const { data, error } = await backend().rpc(name, args ?? {})
  if (error) throw new Error(error.message)
  return data
}
