import { Body, Controller, Get, Param, Post } from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireProjectRole } from "../auth/decorators/require-project-role.decorator";
import { ContractCutoverSurface } from "../contract-cutover/contract-cutover.decorators";
import { ContractDocumentService } from "./contract-document.service";
import { QueueContractDocumentDto } from "./dto/queue-contract-document.dto";
import { ContractNegotiationService } from "./contract-negotiation.service";

@Controller()
export class ContractDocumentController {
  constructor(
    private readonly documents: ContractDocumentService,
    private readonly negotiations: ContractNegotiationService
  ) {}

  @Post("contract-workbench/:contractVersionId/documents")
  @ContractCutoverSurface()
  @RequireProjectRole("contract.create")
  queue(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: QueueContractDocumentDto
  ) {
    return this.documents.queue(contractVersionId, user.id, body);
  }

  @Get("contract-workbench/:contractVersionId/documents")
  list(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.documents.list(contractVersionId, user.id);
  }

  @Get("contract-workbench/:contractVersionId/offline-revisions")
  listOfflineRevisions(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.negotiations.listOfflineRevisionHistory(contractVersionId, user.id);
  }

  @Get("contract-workbench/:contractVersionId/negotiation-rounds")
  listNegotiationRounds(
    @Param("contractVersionId") contractVersionId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.negotiations.listRounds(contractVersionId, user.id);
  }

  @Post("contract-documents/:documentId/retry")
  @ContractCutoverSurface()
  @RequireProjectRole("contract.create")
  retry(
    @Param("documentId") documentId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.documents.retry(documentId, user.id);
  }
}
