import { describe, expect, it } from "vitest";
import { parseAddressRanges } from "../src/auth/operators/client-address";
import {
  type ConsoleOriginSettings,
  deploymentScheme,
  isSameOrTrustedOrigin,
  type OriginSignals,
} from "../src/rest/server/console-origin";

const settings: ConsoleOriginSettings = {
  publicUrl: undefined,
  trustedOrigins: ["http://localhost:3200"],
  trustedProxies: parseAddressRanges("10.0.0.0/8") ?? [],
};

const request = (signals: Partial<OriginSignals> = {}): OriginSignals => ({
  origin: undefined,
  secFetchSite: undefined,
  consoleHeader: false,
  host: "chat.example",
  peer: "203.0.113.5",
  forwardedProto: undefined,
  overTls: false,
  ...signals,
});

describe("the Console's same-origin rule", () => {
  it("accepts the deployment's own origin, scheme, host and port included, or a trusted one", () => {
    for (const origin of [
      "http://chat.example",
      "HTTP://Chat.Example:80",
      "http://localhost:3200",
    ])
      expect(isSameOrTrustedOrigin(settings, request({ origin })), origin).toBe(
        true,
      );
    for (const origin of [
      "https://chat.example",
      "http://chat.example:8080",
      "http://evil.example",
      "http://chat.example.evil.example",
      "null",
      "chat.example",
    ])
      expect(isSameOrTrustedOrigin(settings, request({ origin })), origin).toBe(
        false,
      );
  });

  it("without an Origin or Sec-Fetch-Site (plain http), needs the Console's header", () => {
    expect(
      isSameOrTrustedOrigin(settings, request({ consoleHeader: true })),
    ).toBe(true);
    expect(isSameOrTrustedOrigin(settings, request())).toBe(false);
    // The header never overrides what the browser says about the site.
    for (const secFetchSite of ["same-site", "cross-site", "none"])
      expect(
        isSameOrTrustedOrigin(
          settings,
          request({ consoleHeader: true, secFetchSite }),
        ),
        secFetchSite,
      ).toBe(false);
    expect(
      isSameOrTrustedOrigin(
        settings,
        request({ consoleHeader: true, origin: "http://evil.example" }),
      ),
    ).toBe(false);
  });

  it("without an Origin, needs Sec-Fetch-Site: same-origin", () => {
    expect(
      isSameOrTrustedOrigin(settings, request({ secFetchSite: "same-origin" })),
    ).toBe(true);
    for (const secFetchSite of [undefined, "same-site", "cross-site", "none"])
      expect(
        isSameOrTrustedOrigin(settings, request({ secFetchSite })),
        String(secFetchSite),
      ).toBe(false);
    // An Origin decides, whatever Sec-Fetch-Site says.
    expect(
      isSameOrTrustedOrigin(
        settings,
        request({ origin: "http://evil.example", secFetchSite: "same-origin" }),
      ),
    ).toBe(false);
  });

  it("takes the scheme from CONSOLE_PUBLIC_URL, else TLS or a trusted proxy's X-Forwarded-Proto", () => {
    const https = { ...settings, publicUrl: "https://chat.example" };
    expect(deploymentScheme(https, request())).toBe("https:");
    expect(
      isSameOrTrustedOrigin(https, request({ origin: "http://chat.example" })),
    ).toBe(false);
    expect(
      deploymentScheme(
        { ...settings, publicUrl: "http://chat.example" },
        request({ overTls: true }),
      ),
    ).toBe("http:");
    expect(deploymentScheme(settings, request({ overTls: true }))).toBe(
      "https:",
    );
    expect(
      deploymentScheme(
        settings,
        request({ peer: "10.1.2.3", forwardedProto: "HTTPS, http" }),
      ),
    ).toBe("https:");
    // An untrusted peer's header, or a trusted proxy's http, is plain http.
    expect(
      deploymentScheme(settings, request({ forwardedProto: "https" })),
    ).toBe("http:");
    expect(
      deploymentScheme(
        settings,
        request({ peer: "10.1.2.3", forwardedProto: "http" }),
      ),
    ).toBe("http:");
  });

  it("without a Host, accepts only trusted origins", () => {
    expect(
      isSameOrTrustedOrigin(
        settings,
        request({ host: undefined, origin: "http://chat.example" }),
      ),
    ).toBe(false);
    expect(
      isSameOrTrustedOrigin(
        settings,
        request({ host: undefined, origin: "http://localhost:3200" }),
      ),
    ).toBe(true);
  });
});
