import { Type, type Static } from "typebox";

export const DEFAULT_CODEX_MODEL = "gpt-6.1-sol";

export const Config = Type.Object(
  {
    provider: Type.Literal("openai-codex", { default: "openai-codex" }),
    providers: Type.Object(
      {
        "openai-codex": Type.Object(
          {
            model: Type.String({
              minLength: 1,
              pattern: "\\S",
              default: DEFAULT_CODEX_MODEL,
            }),
          },
          { additionalProperties: false, default: {} },
        ),
      },
      { additionalProperties: false, default: {} },
    ),
    timeoutMs: Type.Integer({
      minimum: 1,
      maximum: 2147483647,
      default: 90000,
    }),
    maxOutputBytes: Type.Integer({
      minimum: 512,
      maximum: 50000,
      default: 30000,
    }),
  },
  { additionalProperties: false },
);

export type SearchConfig = Static<typeof Config>;
