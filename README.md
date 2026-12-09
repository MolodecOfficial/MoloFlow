# MoloFlow Platform

Existing Nuxt/Nitro MoloFlow project. The original source layout (`app/`, `server/`, `stores/`, `electron/`) is preserved.

## Core integration

The application consumes two sibling packages:

- `@moloflow/core` from `../MoloFlow-Core`
- `@moloflow/platform-adapters` from `../MoloFlow-Adapters`

Install from this directory with `npm install`. The local package dependencies build their TypeScript distributions during package preparation.

The browser API plugin now uses Core's JWT decoding and injected-storage auth-header builder. Existing auth helper imports use the browser adapter, while server authorization remains in server-only code.

See `../MoloFlow-Delivery-ARCHITECTURE.md` for boundaries, security rules and migration status.

## Important source-archive limitation

The ZIP supplied for this migration did not include the original package manifest, lockfile, TypeScript config or Electron Forge config. The added manifest is a bootstrap derived from imports, not a recovered lockfile. Pin verified dependency versions before release builds.
