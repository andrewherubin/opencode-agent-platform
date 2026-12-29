---
name: desktop-release
description: Build and release the Quarterdeck desktop app, dashboard UI, bundled node, and site page.
---

# Desktop and Release

Load when changing `ui/`, `app/`, installer config, or release workflows.

## Dashboard UI (`ui/`)
- Separate npm project (React 19 + Vite, own `package.json`/lockfile/`tsconfig.json`); excluded from root tsconfig and tests.
- Dev: `npm --prefix ui install` then `npm run ui:dev`. Build: `npm run ui:build` -> `ui/dist/`, served by the daemon as static assets.
- Source: `ui/src/App.tsx`, `ui/src/main.tsx`, `ui/src/styles.css`; assets in `ui/public/`.

## Electron shell (`app/main.mjs`)
- Spawns or attaches to the daemon on `127.0.0.1:4097`, uses bundled `node.exe` when packaged (`build/node/node.exe`), stores data under `%LOCALAPPDATA%/quarterdeck` (override `AGENT_PLATFORM_HOME`).
- `electron-builder.yml` packages `app/`, `dist/`, `ui/dist/`, `docs/`, `scripts/install-config.mjs`; NSIS x64 installer output goes to `release/`.
- Dev: `npm run desktop:dev`. Full installer: `npm run desktop:build` (build + ui:build + prepare:node + electron-builder).

## Scripts
- `scripts/prepare-node.mjs` copies the Node 24 executable into `build/node/` (override `AGENT_PLATFORM_NODE`).
- `scripts/install-plugin.mjs` copies `dist/plugin.js` to the OpenCode plugins dir (override `OPENCODE_PLUGIN_DIR`).
- `scripts/install-config.mjs` installs `docs/AGENTS.slim.md` + `docs/skills/` into the OpenCode config dir (override `OPENCODE_CONFIG_DIR`).

## Workflows
- `.github/workflows/release.yml` — on `v*` tags: Windows runner, npm ci, ui ci, builds, installer, uploads `release/*.exe`, `.blockmap`, `latest.yml`.
- `.github/workflows/pages.yml` — deploys `site/` to GitHub Pages on changes to `site/**` on `main`.
