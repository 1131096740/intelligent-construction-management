import { BadRequestException } from "@nestjs/common";
import { createCipheriv, createHash } from "node:crypto";

import {
  OperatingProjectionCursorCodec,
  projectionContextFingerprint,
  projectionFingerprintsMatch,
  projectionScopeFingerprint
} from "./operating-projection-cursor";

describe("OperatingProjectionCursorCodec", () => {
  const now = new Date("2026-09-12T01:00:00.000Z");
  const scope = {
    kind: "project" as const,
    projectId: "project-1",
    projectIds: ["project-1"],
    filters: { sourceType: "owner_settlement" }
  };

  it("round-trips an encrypted cursor bound to actor, scope, filters, and page size", () => {
    const codec = new OperatingProjectionCursorCodec("test-secret", () => now);
    const token = codec.issue({
      actorUserId: "user-1",
      requestedAsOf: null,
      requestScope: scope,
      scope,
      projectionContextFingerprint: "a".repeat(64),
      readAt: now.toISOString(),
      cutoffAt: now.toISOString(),
      pageSize: 50,
      position: {
        phase: "facts",
        occurredAt: "2026-09-11T01:00:00.000Z",
        impactId: "internal-impact-id"
      }
    });

    expect(token).not.toContain("internal-impact-id");
    expect(codec.read(token, { actorUserId: "user-1", scope, pageSize: 50 }))
      .toEqual(expect.objectContaining({
        actorUserId: "user-1",
        readAt: now.toISOString()
      }));
  });

  it.each([2, 3])("rejects older cursor V%s with an instruction to restart from page one", (version) => {
    const purpose = `operating-projection-detail-cursor/V${version}`;
    const iv = Buffer.alloc(12, 7);
    const key = createHash("sha256").update(`${purpose}\u0000test-secret`, "utf8").digest();
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(purpose, "utf8"));
    const fingerprint = projectionScopeFingerprint(scope);
    const claims = { version, purpose, actorUserId: "user-1", requestedAsOf: null,
      requestScopeFingerprint: fingerprint, scopeFingerprint: fingerprint, projectionContextFingerprint: "a".repeat(64),
      readAt: now.toISOString(), cutoffAt: now.toISOString(), pageSize: 50,
      position: { phase: "facts", occurredAt: now.toISOString(), impactId: "impact-1" },
      expiresAt: new Date(now.getTime() + 60000).toISOString() };
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(claims)), cipher.final()]);
    const token = [iv, encrypted, cipher.getAuthTag()].map(value => value.toString("base64url")).join(".");
    const codec = new OperatingProjectionCursorCodec("test-secret", () => now);
    expect(() => codec.read(token, { actorUserId: "user-1", scope, pageSize: 50 })).toThrow("刷新第一页");
  });

  it("binds the merged payment-refund coordinate and rejects malformed sources", () => {
    const codec = new OperatingProjectionCursorCodec("test-secret", () => now);
    const input = { actorUserId: "user-1", requestedAsOf: null, requestScope: scope, scope,
      projectionContextFingerprint: "a".repeat(64), readAt: now.toISOString(), cutoffAt: now.toISOString(), pageSize: 50,
      position: { phase: "facts" as const, occurredAt: now.toISOString(), impactId: "refund-1", source: "refund" as const } };
    const token = codec.issue(input);
    expect(codec.read(token, { actorUserId: "user-1", scope, pageSize: 50 }).position).toEqual(input.position);
    expect(() => codec.issue({ ...input, position: { ...input.position, source: "other" } as never })).toThrow();
  });

  it("keeps the encrypted cursor bounded when the resolved scope has many projects", () => {
    const codec = new OperatingProjectionCursorCodec("test-secret", () => now);
    const largeScope = {
      ...scope,
      kind: "projects" as const,
      projectId: undefined,
      projectIds: Array.from({ length: 10_000 }, (_, index) => `project-${index}`)
    };
    const token = codec.issue({
      actorUserId: "user-1",
      requestedAsOf: null,
      requestScope: { ...largeScope, projectIds: [] },
      scope: largeScope,
      projectionContextFingerprint: "b".repeat(64),
      readAt: now.toISOString(),
      cutoffAt: now.toISOString(),
      pageSize: 50,
      position: { phase: "done" }
    });

    expect(Buffer.byteLength(token, "utf8")).toBeLessThan(1_000);
    expect(codec.read(token, {
      actorUserId: "user-1",
      scope: { ...largeScope, projectIds: [] },
      pageSize: 50
    }).scopeFingerprint).toMatch(/^[a-f0-9]{64}$/);
  });

  it.each([
    ["another actor", { actorUserId: "user-2", scope, pageSize: 50 }],
    ["another page size", { actorUserId: "user-1", scope, pageSize: 20 }],
    ["another filter", {
      actorUserId: "user-1",
      requestedAsOf: null,
      scope: { ...scope, filters: { sourceType: "payment_execution" } },
      pageSize: 50
    }]
  ])("rejects %s", (_label, binding) => {
    const codec = new OperatingProjectionCursorCodec("test-secret", () => now);
    const token = codec.issue({
      actorUserId: "user-1",
      requestedAsOf: null,
      requestScope: scope,
      scope,
      projectionContextFingerprint: "c".repeat(64),
      readAt: now.toISOString(),
      cutoffAt: now.toISOString(),
      pageSize: 50,
      position: { phase: "done" }
    });
    expect(() => codec.read(token, binding)).toThrow(BadRequestException);
  });

  it("rejects tampering and expiry", () => {
    let clock = now;
    const codec = new OperatingProjectionCursorCodec("test-secret", () => clock);
    const token = codec.issue({
      actorUserId: "user-1",
      requestedAsOf: null,
      requestScope: scope,
      scope,
      projectionContextFingerprint: "d".repeat(64),
      readAt: now.toISOString(),
      cutoffAt: now.toISOString(),
      pageSize: 50,
      position: { phase: "done" }
    });
    const tamperedToken = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
    expect(() => codec.read(tamperedToken, {
      actorUserId: "user-1", scope, pageSize: 50
    })).toThrow(BadRequestException);
    clock = new Date("2026-09-12T01:16:00.000Z");
    expect(() => codec.read(token, {
      actorUserId: "user-1", scope, pageSize: 50
    })).toThrow(BadRequestException);
  });

  it("rejects non-string and overlong cursor input before decoding", () => {
    const codec = new OperatingProjectionCursorCodec("test-secret", () => now);
    const binding = { actorUserId: "user-1", scope, pageSize: 50 };

    expect(() => codec.read(["not-a-string"], binding)).toThrow(BadRequestException);
    expect(() => codec.read("x".repeat(2_049), binding)).toThrow(BadRequestException);
  });

  it.each([
    ["overlong actor", { actorUserId: "u".repeat(257) }],
    ["overlong requested date", { requestedAsOf: "d".repeat(257) }],
    ["non-ISO read date", { readAt: "2026-09-12" }],
    ["overlong fact id", {
      position: {
        phase: "facts",
        occurredAt: "2026-09-11T01:00:00.000Z",
        impactId: "i".repeat(257)
      }
    }],
    ["non-ISO fact date", {
      position: { phase: "facts", occurredAt: "2026-09-11", impactId: "impact-1" }
    }],
    ["invalid risk project id type", {
      position: { phase: "risks", projectId: 42 }
    }],
    ["overlong risk case id", {
      position: { phase: "risks", clearingCaseId: "c".repeat(257) }
    }],
    ["unsafe risk offset", {
      position: { phase: "risks", itemOffset: Number.MAX_SAFE_INTEGER + 1 }
    }]
  ])("rejects invalid claims on issue: %s", (_label, override) => {
    const codec = new OperatingProjectionCursorCodec("test-secret", () => now);
    expect(() => codec.issue({
      actorUserId: "user-1",
      requestedAsOf: null,
      requestScope: scope,
      scope,
      projectionContextFingerprint: "e".repeat(64),
      readAt: now.toISOString(),
      cutoffAt: now.toISOString(),
      pageSize: 50,
      position: { phase: "done" },
      ...override
    } as never)).toThrow(BadRequestException);
  });

  it("accepts the frozen fact/risk position boundaries and emits at most 2048 characters", () => {
    const codec = new OperatingProjectionCursorCodec("test-secret", () => now);
    for (const position of [
      {
        phase: "facts" as const,
        occurredAt: "2026-09-11T01:00:00.000Z",
        impactId: "i".repeat(256)
      },
      {
        phase: "risks" as const,
        projectId: "p".repeat(256),
        clearingCaseId: "c".repeat(256),
        itemOffset: Number.MAX_SAFE_INTEGER
      }
    ]) {
      const token = codec.issue({
        actorUserId: "user-1",
        requestedAsOf: null,
        requestScope: scope,
        scope,
        projectionContextFingerprint: "f".repeat(64),
        readAt: now.toISOString(),
        cutoffAt: now.toISOString(),
        pageSize: 50,
        position
      });
      expect(token.length).toBeLessThanOrEqual(2_048);
    }
  });

  it("compares fixed-length projection context fingerprints", () => {
    const left = projectionContextFingerprint({ projects: [{ id: "project-1" }] });
    const same = projectionContextFingerprint({ projects: [{ id: "project-1" }] });
    const other = projectionContextFingerprint({ projects: [{ id: "project-2" }] });

    expect(projectionFingerprintsMatch(left, same)).toBe(true);
    expect(projectionFingerprintsMatch(left, other)).toBe(false);
    expect(projectionFingerprintsMatch(left, "not-a-fingerprint")).toBe(false);
  });
});
