import { readFile } from "node:fs/promises";
import { Type, type Static, type TSchema } from "typebox";
import { Check, Default, Errors } from "typebox/value";

const ConfigFile = Type.Object(
  {
    extensions: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  },
  { additionalProperties: false },
);

function validate<S extends TSchema>(
  schema: S,
  value: unknown,
  file: string,
  id: string,
): Static<S> {
  if (Check(schema, value)) return value;

  const details = Errors(schema, value)
    .map((error) => `${error.instancePath || "/"}: ${error.message}`)
    .join("; ");
  throw new Error(
    `Invalid configuration for extension ${JSON.stringify(id)} in ${file}: ${details}`,
  );
}

export async function readConfig<S extends TSchema>(
  id: string,
  schema: S,
  file: string,
): Promise<Static<S>> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return validate(schema, Default(schema, {}), file, id);
    }
    throw new Error(
      `Cannot read configuration for extension ${JSON.stringify(id)} from ${file}`,
      { cause: error },
    );
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `Invalid JSON for extension ${JSON.stringify(id)} in ${file}`,
      { cause: error },
    );
  }

  const { extensions } = validate(ConfigFile, json, file, id);
  const value =
    extensions && Object.hasOwn(extensions, id) ? extensions[id] : {};
  return validate(schema, Default(schema, value), file, id);
}
