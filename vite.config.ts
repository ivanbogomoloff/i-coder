import { execSync } from 'node:child_process'
import { cpSync, createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, type Plugin, type PluginOption } from 'vite'

const rootDir = dirname(fileURLToPath(import.meta.url))
const productDir = resolve(rootDir, '../client-product')
const productPublicDir = resolve(productDir, 'public')

/** Vite ids use `/` even on Windows. */
function vitePath(id: string): string {
  return id.replaceAll('\\', '/')
}

/** Opt-in. Unset or anything other than `1` builds the OSS IDE. */
function productBuildEnabled(): boolean {
  if (process.env.VITE_PRODUCT_I_CODER_RU !== '1') return false
  if (!existsSync(productDir)) {
    throw new Error(
      `VITE_PRODUCT_I_CODER_RU=1 but ${productDir} is missing. Product builds need the monorepo client-product package.`,
    )
  }
  return true
}

type PaymentPackagesInput = {
  title?: string
  intro?: string
  packages?: unknown[]
}

type ApplyPaymentsSeo = (html: string, packages?: unknown) => string

function readPaymentPackages(): PaymentPackagesInput {
  const packagesJsonPath = resolve(productPublicDir, 'packages.json')
  try {
    const parsed = JSON.parse(readFileSync(packagesJsonPath, 'utf8')) as PaymentPackagesInput
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/** SEO placeholders for the payments page. Model families are hardcoded in payments-content. */
function paymentsSeo(apply: ApplyPaymentsSeo): Plugin {
  return {
    name: 'payments-seo',
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        const file = vitePath(ctx.filename ?? '')
        if (!file.endsWith('/payments/index.html')) return html
        return apply(html, readPaymentPackages())
      },
    },
  }
}

function git(cmd: string, fallback = ''): string {
  try {
    return execSync(cmd, { encoding: 'utf8' }).trim()
  } catch {
    return fallback
  }
}

/**
 * Canonical trailing slash for MPA entries so /profile does not fall through to the IDE SPA.
 * Public-only HTML pages (providers, partners, legal docs) are rewritten to …/index.html so SPA fallback
 * does not serve the IDE shell.
 */
function mpaTrailingSlash(product: boolean): Plugin {
  const pages = new Set<string>(['/preview'])
  const publicHtml = new Set<string>(['/preview/'])
  if (product) {
    for (const page of [
      '/profile',
      '/payments',
      '/payment-success',
      '/payment-failed',
      '/providers',
      '/partners',
      '/offer',
      '/payment-refund',
      '/requisites',
      '/personal-data',
      '/tokens',
      '/download',
      '/promo',
      '/docs',
    ]) {
      pages.add(page)
    }
    for (const page of [
      '/payment-success/',
      '/payment-failed/',
      '/providers/',
      '/partners/',
      '/offer/',
      '/payment-refund/',
      '/requisites/',
      '/personal-data/',
      '/tokens/',
      '/download/',
      '/promo/',
      '/docs/',
    ]) {
      publicHtml.add(page)
    }
  }
  const middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const raw = req.url ?? ''
    const q = raw.indexOf('?')
    const pathname = q >= 0 ? raw.slice(0, q) : raw
    const search = q >= 0 ? raw.slice(q) : ''
    if (pages.has(pathname)) {
      res.statusCode = 301
      res.setHeader('Location', pathname + '/' + search)
      res.end()
      return
    }
    if (publicHtml.has(pathname)) {
      req.url = `${pathname}index.html${search}`
    }
    next()
  }
  return {
    name: 'mpa-trailing-slash',
    configureServer(server) {
      server.middlewares.use(middleware)
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware)
    },
  }
}

// Prefer env (docker/CI); otherwise resolve at vite config load (dev / local build).
// Empty when .git is unavailable (e.g. client-only Docker mount) — never bake in "unknown".
const gitCommit = process.env.VITE_GIT_COMMIT || git('git rev-parse --short HEAD', '')
const buildDate = process.env.VITE_BUILD_DATE || new Date().toISOString()
const hmrClientPort = Number(process.env.VITE_HMR_CLIENT_PORT || 0)
/** Set by the Tauri CLI (`TAURI_ENV_PLATFORM`) or an explicit desktop build. */
const desktopBuild = process.env.VITE_DESKTOP === '1' || Boolean(process.env.TAURI_ENV_PLATFORM)
const tauriStub = resolve(rootDir, 'src/lib/platform/tauri-stub.ts')
const product = productBuildEnabled()

const PUBLIC_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
}

function productPublicFile(urlPath: string): string | null {
  let rel = (urlPath.split('?')[0] || '/').replace(/\\/g, '/')
  try {
    rel = decodeURIComponent(rel)
  } catch {
    return null
  }
  if (rel.includes('\0')) return null
  const safe = normalize(rel).replace(/^(\.\.(?:\/|\\|$))+/, '')
  const base = resolve(productPublicDir)
  const file = resolve(base, `.${safe.startsWith('/') ? safe : `/${safe}`}`)
  if (file !== base && !file.startsWith(base + sep)) return null
  const candidates = safe.endsWith('/') ? [join(file, 'index.html'), file] : [file]
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate
    } catch {
      /* missing */
    }
  }
  try {
    if (statSync(file).isDirectory()) {
      const index = join(file, 'index.html')
      if (statSync(index).isFile()) return index
    }
  } catch {
    /* missing */
  }
  return null
}

/** Bare imports in client-product resolve against the client package, not the sibling folder. */
function resolveProductDeps(): Plugin {
  const from = resolve(rootDir, 'index.html')
  return {
    name: 'resolve-product-deps',
    async resolveId(source, importer, options) {
      if (!importer || !vitePath(importer).includes('/client-product/')) return null
      if (
        source.startsWith('.') ||
        source.startsWith('/') ||
        source.startsWith('\0') ||
        source.startsWith('@icoder/')
      ) {
        return null
      }
      return this.resolve(source, from, { ...options, skipSelf: true })
    },
  }
}
function materializeProductPages(): Plugin {
  const write = () => {
    for (const page of ['payments', 'profile'] as const) {
      const src = resolve(productDir, page, 'index.html')
      // Vite 8 joins script src with the page URL (/profile/), so ../../client-product
      // collapses to filesystem /client-product. Keep the script inside the client root
      // and import the real entry from a generated module, which resolves from the file.
      const html = readFileSync(src, 'utf8').replaceAll(
        `../src/${page}/main.ts`,
        './main.ts',
      )
      const destDir = resolve(rootDir, page)
      mkdirSync(destDir, { recursive: true })
      writeFileSync(resolve(destDir, 'index.html'), html)
      writeFileSync(
        resolve(destDir, 'main.ts'),
        `import '../../client-product/src/${page}/main.ts'\n`,
      )
    }
  }
  write()
  return {
    name: 'materialize-product-pages',
    buildStart: write,
    configureServer() {
      write()
    },
  }
}
function mergeProductPublic(): Plugin {
  let outDir = resolve(rootDir, 'dist')
  const serve = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const file = productPublicFile(req.url ?? '/')
    if (!file) {
      next()
      return
    }
    const ext = file.slice(file.lastIndexOf('.')).toLowerCase()
    res.setHeader('Content-Type', PUBLIC_TYPES[ext] ?? 'application/octet-stream')
    createReadStream(file).pipe(res)
  }
  return {
    name: 'merge-product-public',
    configResolved(config) {
      outDir = config.build.outDir
    },
    configureServer(server) {
      server.middlewares.use(serve)
    },
    configurePreviewServer(server) {
      server.middlewares.use(serve)
    },
    closeBundle() {
      if (!existsSync(productPublicDir)) return
      cpSync(productPublicDir, outDir, { recursive: true, force: true })
    },
  }
}

function ossIdeMeta(): Plugin {
  return {
    name: 'oss-ide-meta',
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        const file = ctx.filename ?? ''
        if (resolve(file) !== resolve(rootDir, 'index.html')) return html
        return html
          .replace(/<title>[\s\S]*?<\/title>/, '<title>i-coder - AI IDE</title>')
          .replace(
            /<meta\b[^>]*\bname="description"[^>]*>/,
            '<meta name="description" content="" />',
          )
      },
    },
  }
}

const vitest = {
  test: {
    server: {
      deps: {
        external: ['web-tree-sitter'],
      },
    },
  },
}

// https://vite.dev/config/
export default defineConfig(async () => {
  const plugins: PluginOption[] = [tailwindcss(), svelte(), mpaTrailingSlash(product)]
  if (!product) plugins.push(ossIdeMeta())
  if (product) {
    // Не литерал: сборщик конфига Vite иначе тянет client-product даже при VITE_PRODUCT_I_CODER_RU=0.
    const catalog = pathToFileURL(resolve(productDir, 'src/payments/model-catalog.ts')).href
    const mod = await import(catalog)
    plugins.unshift(resolveProductDeps())
    plugins.unshift(paymentsSeo(mod.applyPaymentsSeo as ApplyPaymentsSeo))
    plugins.unshift(materializeProductPages())
    plugins.push(mergeProductPublic())
  }
  return {
    plugins,
    ...vitest,
    define: {
      'import.meta.env.VITE_GIT_COMMIT': JSON.stringify(gitCommit),
      'import.meta.env.VITE_BUILD_DATE': JSON.stringify(buildDate),
      'import.meta.env.VITE_PRODUCT_I_CODER_RU': JSON.stringify(product ? '1' : '0'),
    },
    server: {
      host: true,
      // Docker already publishes 5173. Desktop must use its own port: the web
      // server on 5173 stubs @tauri-apps, and a window pointed there never leaves the boot screen.
      port: desktopBuild ? 5174 : 5173,
      strictPort: desktopBuild,
      ...(hmrClientPort > 0 ? { hmr: { clientPort: hmrClientPort } } : {}),
      fs: {
        allow: [rootDir, productDir],
      },
      watch: {
        ignored: ['**/src-tauri/**'],
      },
    },
    build: {
      rollupOptions: {
        input: {
          main: resolve(rootDir, 'index.html'),
          ...(product
            ? {
                payments: resolve(rootDir, 'payments/index.html'),
                profile: resolve(rootDir, 'profile/index.html'),
              }
            : {}),
        },
      },
    },
    resolve: {
      alias: [
        {
          find: '@icoder/product-entry',
          replacement: product
            ? resolve(productDir, 'src/register.ts')
            : resolve(rootDir, 'src/lib/product/entry.ts'),
        },
        { find: /^@icoder\/client\//, replacement: `${resolve(rootDir, 'src')}/` },
        { find: /^fs$/, replacement: resolve(rootDir, 'src/lib/treesitter/node-stub.ts') },
        { find: /^path$/, replacement: resolve(rootDir, 'src/lib/treesitter/node-stub.ts') },
        // Web/Docker builds must not ship @tauri-apps. Desktop builds set TAURI_ENV_PLATFORM.
        ...(desktopBuild
          ? []
          : [
              { find: /^@tauri-apps\/api\/core$/, replacement: tauriStub },
              { find: /^@tauri-apps\/api\/event$/, replacement: tauriStub },
              { find: /^@tauri-apps\/api$/, replacement: tauriStub },
              { find: /^@tauri-apps\/plugin-fs$/, replacement: tauriStub },
              { find: /^@tauri-apps\/plugin-dialog$/, replacement: tauriStub },
              { find: /^@tauri-apps\/plugin-http$/, replacement: tauriStub },
              { find: /^@tauri-apps\/plugin-opener$/, replacement: tauriStub },
              { find: /^@tauri-apps\/plugin-deep-link$/, replacement: tauriStub },
            ]),
      ],
      dedupe: [
        '@codemirror/state',
        '@codemirror/view',
        '@codemirror/language',
        '@codemirror/commands',
        '@codemirror/autocomplete',
      ],
    },
  }
})
