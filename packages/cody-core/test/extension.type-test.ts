import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Cody, defineExtension, type ExtensionSpec } from "cody-core";
import { Type } from "typebox";

const schema = Type.Object({
  enabled: Type.Boolean({ default: true }),
  count: Type.Integer({ default: 3 }),
  label: Type.Optional(Type.String()),
});

const factory: ExtensionFactory = defineExtension({
  id: "example",
  config: schema,
  async setup(pi, config, cody) {
    config.enabled satisfies boolean;
    config.count satisfies number;
    config.label satisfies string | undefined;
    cody satisfies Cody;
    cody.configDir satisfies string;
    // @ts-expect-error The injected runtime is typed, not an arbitrary object.
    cody.missing;
    // @ts-expect-error Schema inference must not widen settings to an untyped value.
    config.count satisfies string;
    // @ts-expect-error Unknown settings are not part of the inferred configuration.
    config.missing;
    // @ts-expect-error Optional properties are not guaranteed to be present.
    config.label satisfies string;
    pi.registerCommand("example", { async handler() {} });
    // @ts-expect-error The host remains the real ExtensionAPI, not an untyped facade.
    pi.notAnAPI();
  },
});

const spec = {
  id: "explicit",
  config: schema,
  setup(_pi, config) {
    config.count satisfies number;
  },
} satisfies ExtensionSpec<typeof schema>;

defineExtension(spec) satisfies ExtensionFactory;
factory satisfies ExtensionFactory;

const cody = new Cody({ homeDir: "/tmp/cody-type-check" });
const configuration = cody.loadConfig("example", schema);
configuration satisfies Promise<{
  enabled: boolean;
  count: number;
  label?: string;
}>;
// @ts-expect-error Instance loading preserves schema inference.
configuration satisfies Promise<{ count: string }>;
// @ts-expect-error Configuration locations belong to the runtime, not individual loads.
cody.loadConfig("example", schema, "/tmp/other");
