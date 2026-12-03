# Worktable Desktop

The Desktop app is a Tauri host for Worktable. It can open a local workspace,
connect to a self-hosted server, or sign in to Worktable Cloud. Local connections
use the same workspace identity and host authority as the CLI. The app attaches
to a verified running host or starts its packaged server as a supervised process.

The bundled shell manages connections and native commands. Workspace content
loads in a separate webview with limited capabilities. Keep that separation when
adding native integrations.

## Development

Use macOS, the Bun version in the root `package.json`, and the Rust toolchain
in `rust-toolchain.toml`. Run these commands from the repository root:

```sh
bun install --frozen-lockfile
bun run desktop:dev:isolated
```

The isolated launcher uses disposable, checkout-specific workspace and app-data
directories. It preserves state between runs. To return that environment to
first-run setup:

```sh
bun run desktop:dev:isolated -- --reset
```

Reset only removes state owned by this checkout's isolated launcher. For an
explicit development workspace, supply all three paths:

```sh
WORKTABLE_DESKTOP_WORKSPACE=/path/to/workspace \
WORKTABLE_DESKTOP_APP_DIR=/path/to/app-data \
WORKTABLE_DESKTOP_LOCAL_APP_DIR=/path/to/local-app-data \
bun run desktop:dev
```

Only a release signed with Worktable's Developer ID uses the release Keychain
entry for its Worktable Cloud sign-in. Development and local builds keep a
separate entry and never prompt for the release app's credential. macOS
identifies each ad hoc build separately, so a rebuilt local app may ask once to
use its own entry; choose Always Allow.

The bundled shell is a small React app in `ui/`, built with the web app's
components and theme from `@worktable/ui`. Development serves it with Vite at
`http://127.0.0.1:15321`, reloading as you edit; `bun run --cwd apps/desktop
build:shell` builds it into `dist/shell`, which the app bundles. It reads native
status through the commands in `capabilities/trusted-shell.json` and re-reads
when native announces a change, so it never polls. It follows the window's
appearance, which Desktop sets from the light, dark or system choice in the
Worktable, and which follows macOS until a Worktable has reported one.

Without the local General Sans file, development loads it from Fontshare and
needs internet access for it; otherwise the system-font fallback is used.
Packaged builds remain offline and require the local font described in
[font setup](ui/fonts/README.md). The shell runs under the same content
security policy as packaged builds, which allows no inline scripts or styles;
in development, Vite's own inline tags carry a fixed nonce that only the
development policy allows.

## Build and verify

```sh
bun run desktop:check
bun run desktop:build
bun run desktop:ci
```

`desktop:check` prepares runtime resources and runs the Desktop contracts.
`desktop:build` creates and verifies a local macOS app bundle. `desktop:ci` also
exercises the packaged application's lifecycle with isolated state. These local
builds do not require production signing credentials; distribution signing and
notarization are separate release operations.

Run the browser contracts through the shared harness:

```sh
bun run test:full --suite desktop-browser
```

The [user guide](https://docs.worktable.dev/start/desktop/) covers installation,
connection types and updates. The [build guide](../../docs/building.md) describes release assembly and
verification. Font rights are recorded beside
the [bundled fonts](ui/fonts/README.md).

### Staging builds

Supply `WORKTABLE_DESKTOP_STAGING_ORIGIN` as the canonical HTTPS origin of your
staging deployment when building with the `staging` feature and when verifying
the resulting bundle. There is no default staging endpoint. Production builds
retain their fixed production origin and ignore this staging setting.

For an isolated pre-merge gateway running in the `integration` environment,
set `WORKTABLE_DESKTOP_STAGING_ENVIRONMENT=integration` alongside that origin.
Omitting this setting retains `staging`. The native shell checks the exact
compiled origin and environment and requires the staging WorkOS issuer.
