import "reflect-metadata";
import { PATH_METADATA } from "@nestjs/common/constants";
import {
  POSITION_SCOPE_KEY,
  REQUIRED_POSITIONS_KEY
} from "../auth/decorators/require-positions.decorator";
import { SERVICE_SCOPED_AUTH_KEY } from "../auth/decorators/service-scoped-auth.decorator";
import { OPERATIONAL_WRITE_CONTROLLER_MODULES } from "../operational-write-freeze/operational-write-freeze.registry";
import { OutboundLoanRepaymentController } from "./outbound-loan-repayment.controller";
import { OutboundLoanController } from "./outbound-loan.controller";

describe("OutboundLoanController & OutboundLoanRepaymentController S2-A security & routing", () => {
  it("mounts both controllers on dedicated top-level routes (never under /fund-accounts/*)", () => {
    expect(Reflect.getMetadata(PATH_METADATA, OutboundLoanController)).toBe("outbound-loans");
    expect(Reflect.getMetadata(PATH_METADATA, OutboundLoanRepaymentController)).toBe(
      "outbound-loan-repayments"
    );
  });

  it("classifies both controllers under the finance write-freeze control plane", () => {
    expect(OPERATIONAL_WRITE_CONTROLLER_MODULES.OutboundLoanController).toBe("finance");
    expect(OPERATIONAL_WRITE_CONTROLLER_MODULES.OutboundLoanRepaymentController).toBe("finance");
  });

  it("declares explicit S2-A authorization metadata on every OutboundLoanController route handler", () => {
    const proto = OutboundLoanController.prototype as unknown as Record<string, object>;
    const handlerNames = Object.getOwnPropertyNames(proto).filter(
      (name) => name !== "constructor" && typeof proto[name] === "function"
    );
    expect(handlerNames.length).toBeGreaterThanOrEqual(15);

    for (const name of handlerNames) {
      const fn = proto[name]!;
      const positions = Reflect.getMetadata(REQUIRED_POSITIONS_KEY, fn);
      const scope = Reflect.getMetadata(POSITION_SCOPE_KEY, fn);
      const serviceScoped = Reflect.getMetadata(SERVICE_SCOPED_AUTH_KEY, fn);

      if (positions) {
        expect(scope).toBe("global");
      } else {
        expect(typeof serviceScoped).toBe("string");
      }
    }

    // Strict global role locks on financial disbursement/backfill endpoints
    expect(
      Reflect.getMetadata(REQUIRED_POSITIONS_KEY, proto.borrowerSummaries)
    ).toEqual([
      "chairman",
      "general_manager",
      "deputy_general_manager",
      "finance_director",
      "finance_staff",
      "finance_accountant",
      "comprehensive_director"
    ]);
    expect(Reflect.getMetadata(REQUIRED_POSITIONS_KEY, proto.disburse)).toEqual([
      "comprehensive_director",
      "finance_staff",
      "finance_director"
    ]);
    expect(Reflect.getMetadata(REQUIRED_POSITIONS_KEY, proto.reverseDisbursement)).toEqual([
      "comprehensive_director",
      "finance_director"
    ]);
    expect(Reflect.getMetadata(REQUIRED_POSITIONS_KEY, proto.confirmBackfill)).toEqual([
      "finance_director"
    ]);
    expect(Reflect.getMetadata(REQUIRED_POSITIONS_KEY, proto.returnBackfill)).toEqual([
      "finance_director"
    ]);
    expect(Reflect.getMetadata(REQUIRED_POSITIONS_KEY, proto.reverseBackfill)).toEqual([
      "comprehensive_director",
      "finance_director"
    ]);
  });

  it("declares explicit @RequireGlobalPositions on every OutboundLoanRepaymentController route handler", () => {
    const proto = OutboundLoanRepaymentController.prototype as unknown as Record<string, object>;
    const handlerNames = Object.getOwnPropertyNames(proto).filter(
      (name) => name !== "constructor" && typeof proto[name] === "function"
    );
    expect(handlerNames.length).toBeGreaterThanOrEqual(10);

    for (const name of handlerNames) {
      const fn = proto[name]!;
      const positions = Reflect.getMetadata(REQUIRED_POSITIONS_KEY, fn);
      const scope = Reflect.getMetadata(POSITION_SCOPE_KEY, fn);
      expect(Array.isArray(positions) && positions.length > 0).toBe(true);
      expect(scope).toBe("global");
    }

    expect(Reflect.getMetadata(REQUIRED_POSITIONS_KEY, proto.confirm)).toEqual([
      "finance_director"
    ]);
    expect(Reflect.getMetadata(REQUIRED_POSITIONS_KEY, proto.returnRecord)).toEqual([
      "finance_director"
    ]);
    expect(Reflect.getMetadata(REQUIRED_POSITIONS_KEY, proto.reverse)).toEqual([
      "comprehensive_director",
      "finance_director"
    ]);
  });
});
