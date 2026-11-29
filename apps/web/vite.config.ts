import { defineConfig } from 'vite'
import { cloudflare } from '@cloudflare/vite-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import { codeInspectorPlugin } from 'code-inspector-plugin'
import { fileURLToPath } from 'node:url'

export default defineConfig(({ command, isPreview }) => ({
  server: { port: 3000, strictPort: true },
  resolve: { tsconfigPaths: true },
  plugins: [
    codeInspectorPlugin({
      bundler: 'vite',
      injectTo: fileURLToPath(new URL('./src/router.tsx', import.meta.url)),
    }),
    cloudflare({
      viteEnvironment: { name: 'ssr' },
      config(config) {
        if (command === 'serve' && !isPreview) delete config.secrets
      },
    }),
    tanstackStart({ importProtection: { behavior: 'error' } }),
    viteReact(),
  ],
}))
