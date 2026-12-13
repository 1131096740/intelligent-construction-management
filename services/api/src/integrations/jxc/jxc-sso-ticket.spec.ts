import { createHmac } from "node:crypto";
import {
  buildJxcSsoLaunchUrl,
  buildJxcSsoTicketPayload,
  JXC_SSO_AUDIENCE,
  JXC_SSO_ISSUER,
  JXC_SSO_TICKET_TTL_SECONDS,
  JXC_SSO_VERSION,
  normalizeJxcBaseUrl,
  resolveJxcSsoSecret,
  signJxcSsoTicket
} from "./jxc-sso-ticket";

describe("jxc-sso-ticket", () => {
  it("validates JXC_SSO_SECRET length and rejects empty or short secrets", () => {
    expect(resolveJxcSsoSecret(undefined)).toBeNull();
    expect(resolveJxcSsoSecret("")).toBeNull();
    expect(resolveJxcSsoSecret("short-secret-15")).toBeNull();
    expect(resolveJxcSsoSecret("                ")).toBeNull();
    expect(resolveJxcSsoSecret("0123456789abcdef")).toBe("0123456789abcdef");
  });

  it("normalizes valid http/https base URLs in non-production and enforces https in production", () => {
    expect(normalizeJxcBaseUrl("https://jxc.jgzg.site")).toBe("https://jxc.jgzg.site");
    expect(normalizeJxcBaseUrl("https://jxc.jgzg.site/")).toBe("https://jxc.jgzg.site");
    expect(normalizeJxcBaseUrl("  http://127.0.0.1:18732///  ", { isProduction: false })).toBe(
      "http://127.0.0.1:18732"
    );
    expect(normalizeJxcBaseUrl("  http://localhost:18732/  ", { isProduction: false })).toBe(
      "http://localhost:18732"
    );
    expect(normalizeJxcBaseUrl("http://jxc.jgzg.site", { isProduction: false })).toBeNull();

    // Production rejects all http:// URLs, even loopback
    expect(normalizeJxcBaseUrl("https://jxc.jgzg.site/", { isProduction: true })).toBe(
      "https://jxc.jgzg.site"
    );
    expect(normalizeJxcBaseUrl("http://jxc.jgzg.site", { isProduction: true })).toBeNull();
    expect(normalizeJxcBaseUrl("http://127.0.0.1:18732", { isProduction: true })).toBeNull();
    expect(normalizeJxcBaseUrl("http://localhost:18732", { isProduction: true })).toBeNull();

    expect(normalizeJxcBaseUrl(undefined)).toBeNull();
    expect(normalizeJxcBaseUrl("")).toBeNull();
    expect(normalizeJxcBaseUrl("not-a-url")).toBeNull();
    expect(normalizeJxcBaseUrl("ftp://jxc.jgzg.site")).toBeNull();
    expect(normalizeJxcBaseUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeJxcBaseUrl("https://user:pass@jxc.jgzg.site")).toBeNull();
    expect(normalizeJxcBaseUrl("https://jxc.jgzg.site?foo=bar")).toBeNull();
    expect(normalizeJxcBaseUrl("https://jxc.jgzg.site#hash")).toBeNull();
  });

  it("produces Track 1 compatible HMAC-SHA256 base64url ticket and launch URL", () => {
    const secret = "jxc-shared-sso-secret-32-bytes!!";
    const nowMs = 1_796_493_000_789;
    const payload = buildJxcSsoTicketPayload({
      sub: "user-gm-1",
      name: "张总",
      roleKeys: ["general_manager"],
      globalRoleKeys: ["general_manager"],
      nowMs,
      jti: "11111111-2222-4333-8444-555555555555"
    });

    expect(payload).toEqual({
      v: JXC_SSO_VERSION,
      iss: JXC_SSO_ISSUER,
      aud: JXC_SSO_AUDIENCE,
      jti: "11111111-2222-4333-8444-555555555555",
      iat: 1_796_493_000,
      exp: 1_796_493_000 + JXC_SSO_TICKET_TTL_SECONDS,
      sub: "user-gm-1",
      name: "张总",
      roleKeys: ["general_manager"],
      globalRoleKeys: ["general_manager"]
    });

    const ticket = signJxcSsoTicket(payload, secret);
    expect(ticket).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

    const [payloadB64Url, sigB64Url] = ticket.split(".");
    const expectedPayloadB64Url = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const expectedSigB64Url = createHmac("sha256", secret)
      .update(expectedPayloadB64Url)
      .digest("base64url");

    expect(payloadB64Url).toBe(expectedPayloadB64Url);
    expect(sigB64Url).toBe(expectedSigB64Url);
    expect(JSON.parse(Buffer.from(payloadB64Url, "base64url").toString("utf8"))).toEqual(payload);

    const launchUrl = buildJxcSsoLaunchUrl("https://jxc.jgzg.site", ticket);
    const parsed = new URL(launchUrl);
    expect(parsed.origin).toBe("https://jxc.jgzg.site");
    expect(parsed.pathname).toBe("/api/v1/sso/callback");
    expect(parsed.searchParams.get("ticket")).toBe(ticket);
  });
});
