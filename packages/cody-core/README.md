# cody-core

`cody-core` provides the shared API for Cody extensions. It loads typed configuration and adapts extension definitions to pi. Pi still owns discovery, registration and execution.

The package entry point is the supported boundary: `Cody`, `CodyOptions`, `ExtensionSpec`, `defineExtension`, `collectSessionData`, and the readonly `SessionData` types. Files under `src` are internal. Changes to the exported contracts, configuration layout or validation behavior need the same care as other API changes.

This is a private ESM workspace package for Node.js 22.19 or later. Extensions declare `cody-core` as a runtime dependency. Pi and TypeBox remain peer dependencies, imported from their own packages.

## Defining an extension

`ExtensionSpec` describes an extension's stable ID, TypeBox schema and setup function. `defineExtension` returns a normal pi extension factory. The setup signature is `setup(pi, config, cody)`: pi's native `ExtensionAPI`, configuration inferred from the schema, and the Cody runtime that loaded it. Extensions can use the injected runtime's `configDir` to resolve auxiliary files without creating another `Cody` instance.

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

`defineExtension` creates a default `Cody` runtime when the factory is defined. Each initialization loads configuration with that runtime before passing it to setup, and asynchronous setup is awaited. A configuration error prevents setup from running and is reported through pi's extension loader.

