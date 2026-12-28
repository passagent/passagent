import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { SITE } from './src/site'

const HIDDEN = '<meta name="robots" content="noindex" />\n    '
/** Link previews need full addresses, so these tags are written only when VITE_SITE_URL is set at build time. */
const share = (url: string) => [['property', 'og:type', 'website'], ['property', 'og:url', `${url}/`], ['property', 'og:title', SITE.name], ['property', 'og:description', SITE.description], ['property', 'og:image', `${url}/brand/og.jpg`], ['property', 'og:image:width', '1200'], ['property', 'og:image:height', '630'], ['name', 'twitter:card', 'summary_large_image']]
  .map(([k, n, v]) => `<meta ${k}="${n}" content="${v}" />\n    `).join('')

export default defineConfig(({ mode }) => {
  const url = (loadEnv(mode, '.', 'VITE_').VITE_SITE_URL ?? '').replace(/\/+$/, '')
  return {
    plugins: [react(), {
      name: 'page-head',
      transformIndexHtml: (html: string) => {
        const page = html.replace('{{name}}', SITE.name).replace('{{description}}', SITE.description).replace('<meta name="theme-color"', (m) => (mode === 'preview' ? HIDDEN : url ? share(url) : '') + m)
        // `npm run build:preview` makes a copy that opens from any folder and always starts at the front page
        return mode === 'preview' ? page.replace("location.pathname==='/'&&", '') : page
      },
    }],
    build: { target: 'es2022', chunkSizeWarningLimit: 900 },
    worker: { format: 'es' as const },
    // in development the server of this repository answers these, see `npm start` in the root
    server: { proxy: Object.fromEntries(['/api', '/engine'].map((p) => [p, { target: process.env.API_ORIGIN ?? 'http://127.0.0.1:8787', changeOrigin: false }])) },
  }
})
