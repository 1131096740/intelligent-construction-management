import type { ExecutionContext } from "@nestjs/common";
import { HttpException } from "@nestjs/common";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { OrganizationController } from "../organization/organization.controller";

import {
  RETIRED_WRITE_ENTRIES,
  RetiredWriteEntryGuard
} from "./retired-write-entry.guard";

type RouteUsageManifest = {
  routes: Array<{
    method: string;
    controller: string;
    handler: string;
    usage: string;
  }>;
};

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function manifestRetiredWriteKeys() {
  const path = resolve(
    process.cwd(),
    "../../docs/product/manifests/route-usage.json"
  );
  const manifest = JSON.parse(
    readFileSync(path, "utf8")
  ) as RouteUsageManifest;

  return manifest.routes
    .filter(
      (route) =>
        route.usage === "exit_candidate" &&
        !SAFE_METHODS.has(route.method)
    )
    .map((route) => `${route.controller}.${route.handler}`)
    .sort();
}

function contextFor(input: {
  controller: string;
  handler: string;
  method?: string;
}): ExecutionContext {
  const controller = { [input.controller]: class {} }[input.controller];
  const handler = { [input.handler]: function () {} }[input.handler];

  return {
    getClass: () => controller,
    getHandler: () => handler,
    switchToHttp: () => ({
      getRequest: () => ({ method: input.method ?? "POST" })
    })
  } as unknown as ExecutionContext;
}

describe("POL-19E retired write entry guard", () => {
  it.each([
    "createDepartment", "updateDepartment", "createUser", "updateUser",
    "previewRoleAddition", "applyRoleAddition", "previewRoleRemoval", "applyRoleRemoval"
  ] as const)("lets restored organization handler %s reach its authorization and business checks", (handler) => {
    const context = {
      getClass: () => OrganizationController,
      getHandler: () => OrganizationController.prototype[handler],
      switchToHttp: () => ({ getRequest: () => ({ method: handler.startsWith("update") ? "PATCH" : "POST" }) })
    } as unknown as ExecutionContext;
    expect(new RetiredWriteEntryGuard().canActivate(context)).toBe(true);
  });

  it.each([
    ["CompanyEntityController", "create"],
    ["CompanyEntityController", "update"],
    ["CompanyEntityController", "updateStatus"],
    ["BusinessPartyController", "createVersion"]
  ])("lets authorized master-data entry %s.%s reach business authorization", (controller, handler) => {
    expect(new RetiredWriteEntryGuard().canActivate(contextFor({ controller, handler }))).toBe(true);
  });

  it("keeps the unrequested batch role operation retired", () => {
    expect(() => new RetiredWriteEntryGuard().canActivate(contextFor({
      controller: "OrganizationController", handler: "previewRoleRemovalBatch"
    }))).toThrow(HttpException);
  });

  it.each(["approveSeal", "approveGovernedSeal", "completeGovernedSeal"])(
    "blocks the independent contract seal entry %s",
    (handler) => {
      expect(() => new RetiredWriteEntryGuard().canActivate(contextFor({
        controller: "ContractController", handler
      }))).toThrow(HttpException);
    }
  );

  it("covers every non-read-only exit candidate without an extra tombstone", () => {
    expect(
      RETIRED_WRITE_ENTRIES.map(
        (entry) => `${entry.controller}.${entry.handler}`
      ).sort()
    ).toEqual(manifestRetiredWriteKeys());
  });

  it("returns a permanent Chinese 410 for an old write and leaves reads/current writes alone", () => {
    const guard = new RetiredWriteEntryGuard();
    const retired = RETIRED_WRITE_ENTRIES[0];
    expect(retired).toBeDefined();

    try {
      guard.canActivate(
        contextFor({
          controller: retired!.controller,
          handler: retired!.handler,
          method: "POST"
        })
      );
      throw new Error("expected retired write entry to be rejected");
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(410);
      expect((error as HttpException).getResponse()).toEqual(
        expect.objectContaining({
          statusCode: 410,
          code: "OLD_WRITE_ENTRY_RETIRED",
          message: "该旧办理入口已停止使用，请返回当前业务页面办理"
        })
      );
    }

    expect(
      guard.canActivate(
        contextFor({
          controller: retired!.controller,
          handler: retired!.handler,
          method: "GET"
        })
      )
    ).toBe(true);
    expect(
      guard.canActivate(
        contextFor({
          controller: "CurrentController",
          handler: "submit",
          method: "POST"
        })
      )
    ).toBe(true);
  });
});


describe("unified approval reminder retirement", () => {
  it.each(["ContractController", "PaymentController", "SettlementController"])("returns 410 for %s.remindApproval", controller => {
    const guard = new RetiredWriteEntryGuard();
    try {
      guard.canActivate(contextFor({ controller, handler: "remindApproval" }));
      throw new Error("expected old reminder to be retired");
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(410);
    }
  });
  it("keeps the current unified SMS reminder entry executable", () => {
    expect(new RetiredWriteEntryGuard().canActivate(contextFor({ controller: "ApprovalProgressController", handler: "remind" }))).toBe(true);
  });
});

describe("issue #457 global invoice write retirement", () => {
  it.each([
    "createGlobalInvoice",
    "createRedGlobalInvoice",
    "createReissueGlobalInvoice",
    "voidGlobalInvoice",
    "createClearingAllocation",
    "reverseClearingAllocation",
    "resolveEvidenceRepairImpact"
  ])("returns 410 OLD_WRITE_ENTRY_RETIRED for InvoiceLedgerController.%s", (handler) => {
    const guard = new RetiredWriteEntryGuard();
    try {
      guard.canActivate(contextFor({ controller: "InvoiceLedgerController", handler, method: "POST" }));
      throw new Error(`expected InvoiceLedgerController.${handler} to be retired`);
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(410);
      expect((error as HttpException).getResponse()).toEqual(
        expect.objectContaining({
          statusCode: 410,
          code: "OLD_WRITE_ENTRY_RETIRED"
        })
      );
    }
  });

  it.each([
    "globalInvoiceCapabilities",
    "listGlobalInvoices",
    "listGlobalInvoiceEvidenceRepairImpacts"
  ])("keeps read-only InvoiceLedgerController.%s accessible", (handler) => {
    expect(
      new RetiredWriteEntryGuard().canActivate(
        contextFor({ controller: "InvoiceLedgerController", handler, method: "GET" })
      )
    ).toBe(true);
  });
});

describe("issue #459 legacy V1 contract bill transition write retirement", () => {
  it.each([
    ["save", "PUT"],
    ["confirm", "POST"],
    ["discard", "DELETE"]
  ] as const)("returns 410 OLD_WRITE_ENTRY_RETIRED for ContractBillTransitionController.%s (%s)", (handler, method) => {
    const guard = new RetiredWriteEntryGuard();
    try {
      guard.canActivate(contextFor({ controller: "ContractBillTransitionController", handler, method }));
      throw new Error(`expected ContractBillTransitionController.${handler} to be retired`);
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(410);
      expect((error as HttpException).getResponse()).toEqual(
        expect.objectContaining({
          statusCode: 410,
          code: "OLD_WRITE_ENTRY_RETIRED"
        })
      );
    }
  });

  it.each(["list", "options"])("keeps read-only ContractBillTransitionController.%s accessible", (handler) => {
    expect(
      new RetiredWriteEntryGuard().canActivate(
        contextFor({ controller: "ContractBillTransitionController", handler, method: "GET" })
      )
    ).toBe(true);
  });
});
