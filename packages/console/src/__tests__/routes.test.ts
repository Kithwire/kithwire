import { describe, expect, it } from "vitest";
import { buildNextParam, safeNextPath } from "@/lib/routes";

describe("routes next-redirect validation", () => {
  it("accepts safe relative paths under /console and strips the basePath", () => {
    expect(safeNextPath("/console/users/?app=sure")).toBe("/users/?app=sure");
    expect(safeNextPath("/console/channels/?app=sure&id=c-1")).toBe(
      "/channels/?app=sure&id=c-1",
    );
    expect(safeNextPath("/console/application/?app=sure")).toBe(
      "/application/?app=sure",
    );
    expect(safeNextPath("/console/api-keys/?app=sure")).toBe(
      "/api-keys/?app=sure",
    );
    expect(safeNextPath("/console/push/?app=sure")).toBe("/push/?app=sure");
    expect(safeNextPath("/console/webhooks/?app=sure")).toBe(
      "/webhooks/?app=sure",
    );
    expect(safeNextPath("/console/conversation/?app=sure&id=c-1")).toBe(
      "/conversation/?app=sure&id=c-1",
    );
    expect(safeNextPath("/console/audit/?app=sure")).toBe("/audit/?app=sure");
    expect(safeNextPath("/console/operators/")).toBe("/operators/");
    expect(safeNextPath("/console/deployment-audit/")).toBe(
      "/deployment-audit/",
    );
    expect(safeNextPath("/console/")).toBe("/");
    expect(safeNextPath("/console")).toBe("/");
  });

  it("rejects open redirects, protocol-relative URLs, repeated /console, unknown routes, path traversal, and auth loops", () => {
    expect(safeNextPath("https://evil.example/console/users/")).toBeNull();
    expect(safeNextPath("//evil.example/console/users/")).toBeNull();
    expect(safeNextPath("/console//example.test/")).toBeNull();
    expect(safeNextPath("/console//evil.example/users/")).toBeNull();
    expect(safeNextPath("/console/console/")).toBeNull();
    expect(safeNextPath("/console/console/users/")).toBeNull();
    expect(safeNextPath("/console/unknown/")).toBeNull();
    expect(safeNextPath("/console/../outside")).toBeNull();
    expect(safeNextPath("/other/path")).toBeNull();
    expect(safeNextPath("/console\\evil")).toBeNull();
    expect(safeNextPath("javascript:alert(1)")).toBeNull();
    expect(safeNextPath("/console/sign-in/?next=/console/users/")).toBeNull();
    expect(safeNextPath("/console/set-password/")).toBeNull();
    expect(safeNextPath("")).toBeNull();
    expect(safeNextPath(null)).toBeNull();
  });

  it("builds a /console next param only for non-home, non-auth routes", () => {
    expect(buildNextParam("/", "")).toBeUndefined();
    expect(buildNextParam("/console/", "")).toBeUndefined();
    expect(buildNextParam("/sign-in/", "")).toBeUndefined();
    expect(buildNextParam("/console/sign-in/", "")).toBeUndefined();
    expect(buildNextParam("/users/", "?app=sure")).toBe(
      "/console/users/?app=sure",
    );
    expect(buildNextParam("/console/audit/", "?app=alpha")).toBe(
      "/console/audit/?app=alpha",
    );
  });
});
