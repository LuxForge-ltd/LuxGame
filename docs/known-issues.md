# Known issues and open questions

Found while bringing the AI Studio export up on JOYEUSE on 2026-12-09. None of these changes
gameplay; they are recorded here instead of being fixed speculatively.

## Fixed in 0.0.1

- `npm install` failed: the unused `esbuild ^0.25` dev dependency conflicted with Vite 8's peer
  range. It was removed and a `package-lock.json` added.
- `npm run dev` failed on Windows: `server.ts` looked only for `.venv/bin/python` and `python3`.
  It now uses `.venv\Scripts\python.exe` and `python` on Windows.
- `npm start` set `NODE_ENV` with POSIX syntax. It now passes `--production`.

## Fixed in 0.0.7

- The unused `@google/genai` and `dotenv` packages and the AI Studio `.env.example` (Gemini key,
  `APP_URL`) are removed.
- The deployed game no longer runs a Node server: nginx serves the built game and passes `/api/*`
  and `/ws` to the API.

## Open

- **One shared world.** Every visitor controls the same robot and sees the same state. Fine for a
  protected prototype; it matters before wider testing.
- **No persistence.** A restart or deploy resets the world (intended for now).
- **Unseeded randomness.** Animal wandering uses Python's global `random`, so runs are not
  reproducible. Robot rules do not depend on it.
- **Leftovers from AI Studio.** `metadata.json` and the package
  name `react-example` are AI Studio's; `bun.lock` remains beside `package-lock.json` (npm is used
  here).
- **Bundle size.** The frontend is one 1.5 MB script (Phaser); no code splitting.
- **Warnings.** Vite warns about `__dirname` in `vite.config.ts`, and `http-proxy` (development
  server only) triggers Node's `util._extend` deprecation warning.
- **External fonts.** `index.html` still loads DM Sans and Outfit from Google Fonts as a fallback;
  the interface font, Pixelify Sans, is bundled.
- **Piles ignore all-but-one.** Picking up a pile takes what fits; all-but-one and locks apply to
  LuxBot's and the boxes' inventories, not to piles on the ground.
- **Storage boxes cannot be removed.** They can be moved (with their contents), so their items
  can never be destroyed by removing a box.
- **Interface scale, sound, music, controls, save and load** are in the menu but not available yet.
- **Internet path after sign-in.** The WebSocket works on the LAN through Nginx Proxy Manager.
  From the internet, Cloudflare Access gates the name; play after signing in is not yet
  confirmed. See [deployment.md](deployment.md).
- **Plain HTTP on the LAN.** `http://luxgame.luxforge.dev` is served without a redirect to HTTPS,
  because the Nginx Proxy Manager catch-all does not force SSL.
