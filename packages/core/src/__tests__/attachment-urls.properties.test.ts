import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isUsableAttachmentUrl } from "../attachments/attachment-urls";
import { fuzzParameters, fuzzTimeout } from "../testing";
import { parseWebUrl } from "../url/web-url";

const EXPIRY_MARGIN_MS = 5_000;
const signedAt = fc.date({
  min: new Date("2020-01-01T00:00:00Z"),
  max: new Date("2030-01-01T00:00:00Z"),
  noInvalidDate: true,
});
const amzDate = (date: Date) =>
  date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");

const signedUrl = fc
  .tuple(signedAt, fc.integer({ min: 1, max: 604_800 }), fc.webSegment())
  .map(([date, expires, key]) => ({
    url: `https://storage.example/bucket/${key}?X-Amz-Date=${amzDate(date)}&X-Amz-Expires=${expires}&X-Amz-Signature=abc`,
    expiresAt: date.getTime() + expires * 1000,
  }));
const anyUrl = fc.oneof(
  signedUrl.map(({ url }) => url),
  fc.webUrl({ withQueryParameters: true, withFragments: true }),
  fc.string(),
  fc.constantFrom(
    "https://s.example/k?X-Amz-Date=garbage&X-Amz-Expires=60",
    "https://s.example/k?X-Amz-Date=20261005T000000Z&X-Amz-Expires=soon",
    "javascript:alert(1)",
  ),
);
const now = fc.integer({
  min: Date.parse("2019-01-01T00:00:00Z"),
  max: Date.parse("2031-01-01T00:00:00Z"),
});

describe("isUsableAttachmentUrl", () => {
  it(
    "is usable until five seconds before its signature expires, never after",
    () => {
      fc.assert(
        fc.property(signedUrl, now, ({ url, expiresAt }, at) => {
          expect(isUsableAttachmentUrl(url, at)).toBe(
            expiresAt > at + EXPIRY_MARGIN_MS,
          );
        }),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  it(
    "only becomes unusable as time passes, never usable again",
    () => {
      fc.assert(
        fc.property(anyUrl, now, now, (url, a, b) => {
          const [earlier, later] = a <= b ? [a, b] : [b, a];
          if (isUsableAttachmentUrl(url, later))
            expect(isUsableAttachmentUrl(url, earlier)).toBe(true);
        }),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );

  it(
    "is never usable for a URL parseWebUrl refuses",
    () => {
      fc.assert(
        fc.property(anyUrl, now, (url, at) => {
          if (parseWebUrl(url) === null)
            expect(isUsableAttachmentUrl(url, at)).toBe(false);
        }),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );
});
