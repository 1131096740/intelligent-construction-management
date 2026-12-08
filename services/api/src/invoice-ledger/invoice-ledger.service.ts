import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import {
  globalInvoiceCapabilities,
  listGlobalInvoiceEvidenceRepairImpacts,
  listGlobalInvoices
} from "./invoice-ledger-global";
import {
  coverageForPaymentIds,
  coverageForProcurementIds,
  detailForPayment,
  detailForProcurement
} from "./invoice-ledger-read";

@Injectable()
export class InvoiceLedgerService {
  constructor(private readonly prisma: PrismaService) {}

  async globalInvoiceCapabilities(actorUserId: string) {
    return globalInvoiceCapabilities({ prisma: this.prisma }, actorUserId);
  }

  async listGlobalInvoices(actorUserId: string) {
    return listGlobalInvoices(
      { globalInvoiceCapabilities: (id) => this.globalInvoiceCapabilities(id), prisma: this.prisma },
      actorUserId
    );
  }

  async listGlobalInvoiceEvidenceRepairImpacts(actorUserId: string) {
    return listGlobalInvoiceEvidenceRepairImpacts(
      { globalInvoiceCapabilities: (id) => this.globalInvoiceCapabilities(id), prisma: this.prisma },
      actorUserId
    );
  }

  async coverageForProcurementIds(
    procurementIds: readonly string[],
    client: PrismaService | Prisma.TransactionClient = this.prisma
  ) {
    return coverageForProcurementIds(procurementIds, client);
  }

  async coverageForPaymentIds(
    paymentIds: readonly string[],
    client: PrismaService | Prisma.TransactionClient = this.prisma
  ) {
    return coverageForPaymentIds(
      (ids, tx) => this.coverageForProcurementIds(ids, tx),
      paymentIds,
      client
    );
  }

  async detailForProcurement(
    procurementId: string,
    client: PrismaService | Prisma.TransactionClient = this.prisma
  ) {
    return detailForProcurement(procurementId, client);
  }

  async detailForPayment(
    paymentId: string,
    client: PrismaService | Prisma.TransactionClient = this.prisma
  ) {
    return detailForPayment(
      (id, tx) => this.detailForProcurement(id, tx),
      paymentId,
      client
    );
  }
}
