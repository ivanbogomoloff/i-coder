# i-coder client

i-coder - AI IDE for agent coding, built as an analog (similar to) of Cursor. You work in a project while the agent reads the code, plans changes, and applies them.

This package is that IDE: a file tree, a code editor, and chat modes Ask, Plan, and Agent. The same app runs in the browser (Vite, Svelte 5, TypeScript, CodeMirror) and as a desktop app (Tauri, `src-tauri/`).

A build from this directory is the open-source IDE without sign-in, payments, or cloud projects. Those product features need the sibling `client-product/` package, which sets `VITE_PRODUCT_I_CODER_RU=1`.

Both targets need Node.js 22. Install dependencies once from this directory:

```bash
npm ci
```

## Web

```bash
npm run dev
```

The app is at http://localhost:5173.

```bash
npm run build
npm run preview
```

`npm run build` writes the static site to `dist/`.

Product build (sign-in, payments, cloud), from `client-product/`:

```bash
npm run dev
npm run build
```

## Desktop

Requires the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) (Rust and the system libraries for your OS).

```bash
npm run tauri dev
```

The dev window loads http://localhost:5174.

```bash
npm run tauri build
```

Installers land under `src-tauri/target/release/bundle/`.

Product build, from `client-product/`:

```bash
npm run tauri -- dev
npm run tauri -- build
```

A live demo is available at [https://i-coder.ru](https://i-coder.ru).
