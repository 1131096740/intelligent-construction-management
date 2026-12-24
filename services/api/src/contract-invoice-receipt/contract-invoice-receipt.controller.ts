import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
  UploadedFile,
  UseInterceptors
} from "@nestjs/common";
import type { AuthenticatedUser } from "../auth/auth.types";
import { CurrentUser } from "../auth/decorators/current-user.decorator";
import { RequireScopedPositions } from "../auth/decorators/require-positions.decorator";
import { fileContentDisposition } from "../file/download-content-disposition";
import { type DiskOrMemoryUploadedFile, FileInterceptor } from "../file/uploaded-file";
import { stripUndefinedDtoFields } from "../validation/dto-input-helpers";
import {
  CONTRACT_INVOICE_RECEIPT_READ_ROLE_KEYS,
  ContractInvoiceReceiptService
} from "./contract-invoice-receipt.service";
import {
  CreateContractInvoiceReceiptDto,
  VoidContractInvoiceReceiptDto
} from "./dto/contract-invoice-receipt.dto";

@Controller("contracts")
export class ContractInvoiceReceiptController {
  constructor(private readonly invoiceReceipts: ContractInvoiceReceiptService) {}

  @Get(":contractId/invoice-receipts")
  @Header("Cache-Control", "no-store")
  @RequireScopedPositions(...CONTRACT_INVOICE_RECEIPT_READ_ROLE_KEYS)
  listByContract(
    @Param("contractId", ParseUUIDPipe) contractId: string,
    @CurrentUser() user: AuthenticatedUser
  ) {
    return this.invoiceReceipts.listByContract(contractId, user.id);
  }

  @Post(":contractId/invoice-receipts")
  @RequireScopedPositions("finance_accountant", "finance_director")
  create(
    @Param("contractId", ParseUUIDPipe) contractId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateContractInvoiceReceiptDto
  ) {
    return this.invoiceReceipts.create(
      contractId,
      user.id,
      stripUndefinedDtoFields(body) as CreateContractInvoiceReceiptDto
    );
  }

  @Post(":contractId/invoice-receipts/:receiptId/void")
  @RequireScopedPositions("finance_director")
  voidReceipt(
    @Param("contractId", ParseUUIDPipe) contractId: string,
    @Param("receiptId", ParseUUIDPipe) receiptId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: VoidContractInvoiceReceiptDto
  ) {
    return this.invoiceReceipts.voidReceipt(
      contractId,
      receiptId,
      user.id,
      stripUndefinedDtoFields(body) as VoidContractInvoiceReceiptDto
    );
  }

  @Post(":contractId/invoice-receipts/files")
  @RequireScopedPositions("finance_accountant", "finance_director")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: Number(process.env.FILE_UPLOAD_MAX_BYTES ?? 104_857_600) }
    })
  )
  uploadAttachment(
    @Param("contractId", ParseUUIDPipe) contractId: string,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: DiskOrMemoryUploadedFile | undefined
  ) {
    return this.invoiceReceipts.uploadAttachment(contractId, user.id, file);
  }

  @Get(":contractId/invoice-receipts/:receiptId/attachment")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  @RequireScopedPositions(...CONTRACT_INVOICE_RECEIPT_READ_ROLE_KEYS)
  async readAttachment(
    @Param("contractId", ParseUUIDPipe) contractId: string,
    @Param("receiptId", ParseUUIDPipe) receiptId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query("download") download?: string
  ) {
    const result = await this.invoiceReceipts.readAttachment(contractId, receiptId, user.id);
    return new StreamableFile(result.buffer, {
      type: result.mimeType,
      disposition: fileContentDisposition(
        result.fileName,
        download === "1" ? "attachment" : "inline"
      )
    });
  }
}
