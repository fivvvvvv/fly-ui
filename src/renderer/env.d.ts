/// <reference types="vite/client" />
import type { FlyApi } from '@shared/ipc/api'

declare global {
  interface Window {
    flyApi: FlyApi
  }
}

export {}
