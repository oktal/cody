import { Type, type Static } from "typebox";

const section = { additionalProperties: false, default: {} } as const;
export const Config = Type.Object(
  {
    header: Type.Object(
      {
        title: Type.String({ default: "Cody" }),
        subtitle: Type.String({ default: "Powered by Pi" }),
      },
      section,
    ),
    tools: Type.Object(
      {
        grouping: Type.Union(
          [Type.Literal("consecutive"), Type.Literal("individual")],
          { default: "consecutive" },
        ),
        diffPreviewLines: Type.Integer({ minimum: 0, default: 16 }),
      },
      section,
    ),
    activity: Type.Object(
      {
        showElapsed: Type.Boolean({ default: true }),
        completion: Type.Union(
          [Type.Literal("hidden"), Type.Literal("duration")],
          { default: "hidden" },
        ),
      },
      section,
    ),
    editor: Type.Object(
      {
        border: Type.Union([Type.Literal("subtle"), Type.Literal("standard")], {
          default: "standard",
        }),
      },
      section,
    ),
  },
  { additionalProperties: false },
);
export type UIConfig = Static<typeof Config>;
