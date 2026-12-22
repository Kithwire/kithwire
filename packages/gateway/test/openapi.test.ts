import { OpenApi } from "effect/http-api";
import { describe, expect, it } from "vitest";
import { RestApi } from "../src/rest/api/api";

const document = OpenApi.fromApi(RestApi);
const operations = Object.entries(document.paths).flatMap(([path, item]) =>
  Object.entries(item as Record<string, Record<string, unknown>>).map(
    ([method, operation]) => ({ path, method, operation }),
  ),
);

// Found by Schemathesis (scripts/schemathesis/run.ts): the document allowed
// any string for ids the gateway refuses with 400, and left 400s and the
// metrics response undocumented, so every generated id looked valid.
describe("the OpenAPI document", () => {
  it.each(operations)(
    "$method $path constrains every path parameter and documents 400",
    ({ operation }) => {
      const parameters = (operation["parameters"] ?? []) as Array<{
        in: string;
        name: string;
        schema: Record<string, unknown>;
      }>;
      for (const parameter of parameters.filter((p) => p.in === "path"))
        expect(
          "pattern" in parameter.schema || "maxLength" in parameter.schema,
          parameter.name,
        ).toBe(true);
      expect(Object.keys(operation["responses"] as object)).toContain("400");
    },
  );

  it("describes /metrics as Prometheus text", () => {
    const metrics = document.paths["/metrics"]?.get as {
      responses: Record<string, { content: Record<string, unknown> }>;
    };
    expect(Object.keys(metrics.responses["200"]!.content)).toEqual([
      "text/plain",
    ]);
  });

  it.each([
    "post /channels",
    "post /channels/{channelId}/participants",
    "post /admin/v1/applications/{app}/channels",
    "post /admin/v1/applications/{app}/channels/{channelId}/participants",
  ])("documents the member limit's 400 on %s", (route) => {
    const [method, path] = route.split(" ") as [string, string];
    const { operation } = operations.find(
      (candidate) => candidate.method === method && candidate.path === path,
    )!;
    const responses = operation["responses"] as Record<string, unknown>;
    expect(JSON.stringify(responses["400"])).toContain(
      "#/components/schemas/ChannelFullEncoded",
    );
    expect(document.components.schemas["ChannelFullEncoded"]).toMatchObject({
      required: ["error", "max_members"],
    });
  });
});

describe("the Console's endpoints in the OpenAPI document", () => {
  it("documents the deployment-level Admin API", () => {
    for (const route of [
      "get /admin/v1/me",
      "get /admin/v1/applications",
      "get /admin/v1/operators",
      "post /admin/v1/operators",
      "patch /admin/v1/operators/{operatorId}",
      "post /admin/v1/operators/{operatorId}/reset-link",
    ])
      expect(
        operations.some(({ method, path }) => `${method} ${path}` === route),
        route,
      ).toBe(true);
  });

  it("leaves Better Auth's /api/auth out", () => {
    expect(
      Object.keys(document.paths).filter((path) => path.startsWith("/api/")),
    ).toEqual([]);
  });
});
