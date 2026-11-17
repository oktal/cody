# cody-core

`cody-core` provides the shared API for Cody extensions. It loads typed configuration and adapts extension definitions to pi. Pi still owns discovery, registration and execution.

The package entry point is the supported boundary: `Cody`, `CodyOptions`, `ExtensionSpec` and `defineExtension`. Files under `src` are internal. Changes to the exported contracts, configuration layout or validation behavior need the same care as other API changes.

This is a private ESM workspace package for Node.js 22.19 or later. Extensions declare `cody-core` as a runtime dependency. Pi and TypeBox remain peer dependencies, imported from their own packages.

## Defining an extension

`ExtensionSpec` describes an extension's stable ID, TypeBox schema and setup function. `defineExtension` returns a normal pi extension factory. Setup receives pi's native `ExtensionAPI` and configuration inferred from the schema.

```ts
import { defineExtension } from "cody-core";
import { Type } from "typebox";

const GreetingConfig = Type.Object({
  message: Type.String({ default: "Hello" }),
}, { additionalProperties: false });

export default defineExtension({
  id: "greeting",
  config: GreetingConfig,
  setup(pi, config) {
    pi.registerCommand("hello", {
      async handler(_args, ctx) {
        ctx.ui.notify(config.message, "info");
      },
    });
  },
});
```

`defineExtension` creates a default `Cody` runtime when the factory is defined. Each initialization loads configuration before calling setup, and asynchronous setup is awaited. A configuration error prevents setup from running and is reported through pi's extension loader.

## Runtime and configuration

A `Cody` instance owns a persistent `homeDir` and derives `configDir` as `<homeDir>/config`. Relative homes are resolved against the working directory at construction. Without an explicit home, the root is `$XDG_CONFIG_HOME/cody`, or `~/.config/cody` when `XDG_CONFIG_HOME` is unset or relative.

An explicit instance can load the same schema from a different home:

```ts
import { Cody } from "cody-core";

const cody = new Cody({ homeDir: "/path/to/cody" });
const config = await cody.loadConfig("greeting", GreetingConfig);
```

This instance does not change the runtime used by the standalone `defineExtension` helper.

Configuration is read from `<homeDir>/config/config.json`. The `extensions` map uses the IDs declared in extension specs:

```json
{
  "extensions": {
    "greeting": {
      "message": "Hello from Cody"
    }
  }
}
```

A missing file or extension section starts as `{}`. Schema defaults fill missing settings, and existing values are validated without coercion. Required settings without defaults still fail validation. Unknown setting keys follow the schema's `additionalProperties` rule.

Invalid JSON, other read errors and validation failures reject with file and extension details. Validation errors also identify the affected fields. Each load rereads the file; loading does not create directories, write defaults, merge project settings or watch for changes.

## Checks

From the repository root, `npm run check` checks the TypeScript contracts and runs the configuration tests. Test fixtures create isolated `Cody` homes and remove them automatically, without changing process environment variables.
