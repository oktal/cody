# cody-statusline

A configurable Pi footer using Cody's typed session data. The default preset, [`cody`](src/presets/cody.ts), is inspired by [AKCodez's statusline](https://gist.github.com/AKCodez/ffb420ba6a7662b5c3dda2edce7783de): project directory, Git branch, a 20-block RGB context bar, estimated cost and model. The bar changes indicators at 20%, 70% and 90%. Unknown context usage displays `--%`.

The default formatter prefixes every section with a Nerd Font icon: project directory, branch, context (including unknown usage), cost and model. A Nerd Font must be selected in the terminal; emoji font support is not required. The gradient bar uses Unicode block characters.

The directory label is not a detected repository name. Added/removed-line counts are omitted because Pi's public extension API does not supply equivalent totals. Other extensions' `setStatus()` messages remain visible on a separate row.

## Configuration

Settings live under `extensions.statusline` in `<Cody home>/config/config.json`:

```json
{
  "extensions": {
    "statusline": {
      "enabled": true,
      "formatter": "./statusline.ts"
    }
  }
}
```

`enabled` defaults to `true`. Omitting `formatter` selects the built-in `cody` preset. Presets live in `src/presets/`; `cody` is currently the only preset. Relative formatter paths resolve against Cody's configuration directory; absolute paths are accepted. Setting `enabled` to `false` leaves Pi's footer alone and does not load a formatter. Unknown settings and invalid values are rejected by the core configuration loader.

Configuration and formatter source changes take effect on Pi's `/reload`. The extension does not watch files or discover project-local formatters. An explicitly configured formatter that fails to load produces an error instead of silently selecting the default.

## TypeScript formatter

A formatter default-exports a synchronous function accepting `SessionData` and returning a string:

```ts
import type { SessionData } from "cody-core";
import { style } from "cody-statusline";

export default function statusline(session: SessionData): string {
  return [
    style.bold.magenta(session.model?.display_name ?? "No model"),
    style.yellow(`$${session.cost.total_cost_usd.toFixed(2)}`),
  ].join(style.dim(" | "));
}
```
