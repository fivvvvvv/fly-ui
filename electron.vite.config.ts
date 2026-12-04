import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import type { Plugin } from 'vite'

/**
 * Keeps strict `script-src 'self'` in production builds while permitting Vite React
 * Fast Refresh inline script only during `vite serve` (dev mode).
 */
function devCspPlugin(): Plugin {
  return {
    name: 'fly-ui-dev-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace(
        "script-src 'self';",
        "script-src 'self' 'unsafe-inline';",
      ).replace(
        "connect-src 'self' http://127.0.0.1:*;",
        "connect-src 'self' ws://localhost:* http://localhost:* http://127.0.0.1:*;",
      )
    },
  }
}

export default defineConfig({
  main: {
    build: {
      externalizeDeps: true,
      minify: true,
    },
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@main': resolve('src/main'),
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: false,
      isolatedEntries: true,
      minify: true,
    },
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
      },
    },
  },
  renderer: {
    build: {
      minify: true,
      cssMinify: true,
    },
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer'),
        '@shared': resolve('src/shared'),
      },
    },
    plugins: [react(), tailwindcss(), devCspPlugin()],
  },
})
