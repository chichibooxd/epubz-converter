# epubz studio (Vite app)

A **static, installable web app** for the `epubz` converter. It runs entirely in the
browser using WebAssembly: 7-Zip (`7z-wasm`), JPEG XL (`@jsquash/jxl`, libjxl) and
`fflate` for EPUB ZIP handling. No server is required, so it deploys to GitHub Pages and
works on a phone — including offline after the first visit.

![epubz studio](public/ui-browser.png)

## Features

* EPUB → epubz: spec-compliant 7z (stored `mimetype` first, LZMA2 entries, non-solid).
* epubz → EPUB: reads 7z, decodes JPEG XL to PNG/JPEG, rewrites XHTML/SVG/CSS/`srcset`
  references and the OPF media types.
* Optional EPub → epubz JPEG XL encoding (lossless or lossy).
* Metadata/cover/validation summary for epubz files.
* Works offline (service worker) and can be installed to the home screen (PWA manifest).
* Optional local server mode: if the Vite/Node backend is running with the Java `epubz`
  CLI, the app automatically uses it instead of the browser engine.

## Develop

```bash
npm install
npm run dev        # http://127.0.0.1:5175, browser engine (no backend needed)
```

Optional server mode with the Java CLI:

```bash
npm run dev:full   # Vite + Node API at 4174; app auto-detects the server
```

The Java CLI needs to be installed (`epubz` on `PATH`, or `EPUBZ_BIN`). Without it, the
app falls back to the browser engine.

## Build & run

```bash
npm run build      # static site in dist/
npm start          # serves dist/ + optional Node API at http://127.0.0.1:4174
```

The build is fully static; `npm start` is only needed if you want the local server/CLI
engine. The static site can be served by anything, e.g.:

```bash
python3 -m http.server 8000 --directory dist
```

## Deploy to GitHub Pages

The repository contains [`.github/workflows/pages.yml`](.github/workflows/pages.yml).

1. Push this repository to GitHub (the workflow triggers on `main`/`master`).
2. Repository **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. The app is published at `https://<user>.github.io/<repo>/`.

`vite.config.ts` uses `base: './'`, so project pages under a subpath work without
configuration. The app detects the absence of `/api/health` and switches to the browser
engine automatically.

## Browser support & limits

* Chrome/Brave/Edge and Android Chrome are the primary targets (tested in Brave 157
  incognito on a `/repo/` subpath and at a 390×844 mobile viewport).
* Safari 16+ should work; iOS may be slower due to single-threaded JPEG XL WASM.
* File size is capped at 200 MB for the in-browser engine (memory), 512 MB for the
  optional server.
* DRM/encrypted publications are rejected.
* First load fetches ~4 MB of WASM; the service worker caches it for offline use.

## Service worker / PWA

`public/sw.js` is registered in production builds. It uses network-first with cache
fallback and excludes `/api/` requests. `public/manifest.webmanifest` plus the 192/512
icons make the app installable from Chrome/Brave (“Add to Home Screen / Install app”).

## Optional local API

`server/index.mjs` exposes:

* `GET /api/health`
* `POST /api/upload` — raw body, filename in `X-Filename`
* `POST /api/inspect` — `{ uploadId }`
* `POST /api/convert` — `{ uploadId, jxl, jxlQuality, image, jpegQuality, level, verify }`
* `GET /api/download/:id`

Configuration: `PORT` (4174), `HOST` (127.0.0.1), `EPUBZ_BIN`, `EPUBZ_DJXL`,
`EPUBZ_CJXL`. Uploads and jobs are stored in the system temp directory and expire after
two hours. Bind to loopback unless you add authentication.

## Implementation

| Path | Purpose |
|------|---------|
| `src/engine/sevenzip.ts` | 7z read/write via `7z-wasm` (two-step write: Copy mimetype, then LZMA2) |
| `src/engine/epubz.ts` | inspect/convert pipeline, image planning, verification |
| `src/engine/rewrite.ts` | XHTML/SVG/CSS/OPF reference rewriting |
| `src/engine/ocf.ts` | container.xml + OPF parsing |
| `src/App.tsx` | UI and engine auto-detection |
| `server/index.mjs` | optional Node backend around the Java CLI |

## Credits

`7z-wasm` (7-Zip, LGPL), `@jsquash/jxl` (libjxl, Apache-2.0), `fflate` (MIT), React
(MIT), Vite (MIT).

## License

This app is free software: you can redistribute it and/or modify it under the terms of
the GNU General Public License as published by the Free Software Foundation, either
version 3 of the License, or (at your option) any later version. See [LICENSE](LICENSE).

Third-party components: `7z-wasm` (LGPL-2.1+), `@jsquash/jxl` / libjxl (Apache-2.0),
`fflate` (MIT), React and Vite (MIT).
