import { Result, Schema, SchemaIssue } from "effect";
import { secretProblem } from "./secret-rules";

// Names what is wrong without the value: these documents hold secrets.
const withoutInput: SchemaIssue.LeafHook = (issue) => {
  switch (issue._tag) {
    case "MissingKey":
      return "is missing";
    case "UnexpectedKey":
      return "is not allowed";
    case "InvalidType":
      return "has the wrong type";
    default:
      return "is invalid";
  }
};

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: withoutInput,
});

// A JSON document of secrets decoded by `schema`, or where it is wrong.
export const decodeSecretJson = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  text: string,
): Result.Result<S["Type"], string> => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    // JSON.parse quotes the input in its message, so it is not reported.
    return Result.fail("is not valid JSON");
  }
  return Result.mapError(Schema.decodeUnknownResult(schema)(json), (error) =>
    formatIssues(error.issue)
      .issues.map(
        ({ path, message }) =>
          `${path?.length ? path.join(".") : "the document"} ${message}`,
      )
      .join("; "),
  );
};

// A secret key: whatever secret-rules.ts accepts.
export const SecretKey = Schema.String.check(
  Schema.makeFilter((key) => secretProblem(key) ?? true),
);

// An object whose every key passes `isKey`. Schema.Record ignores the keys its
// key schema refuses instead of failing, so the keys are checked here.
export const KeyedRecord = <Value extends Schema.Constraint>(
  isKey: (key: string) => boolean,
  keyRule: string,
  value: Value,
) =>
  Schema.Record(Schema.String, value).check(
    Schema.makeFilter(
      (record) =>
        Object.keys(record).every(isKey) || `has a key that ${keyRule}`,
    ),
  );
