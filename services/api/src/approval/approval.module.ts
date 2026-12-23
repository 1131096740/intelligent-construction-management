import { ApprovalTransitionNotificationService } from "./approval-transition-notification.service";
import { DutyDigestSmsService } from "./duty-digest-sms.service";
import { IndependentRejectionNotificationService } from "./independent-rejection-notification.service";
import { OverdueDutySmsService } from "./overdue-duty-sms.service";
import { GeneralProcurementRequestNotificationModule } from "../general-procurement/general-procurement-request-notification.module";
import { ApprovalRuleAssignmentsController } from "./approval-rule-assignments.controller";
import { ApprovalRuleAssignmentsService } from "./approval-rule-assignments.service";
import {SpotProcurementApprovalNotificationService} from "../spot-procurement/spot-procurement-approval-notification.service";
import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { DatabaseModule } from "../database/database.module";
import { FileModule } from "../file/file.module";
import { SpotProcurementAccessModule } from "../spot-procurement/spot-procurement-access.module";
import { ApprovalDelegationController } from "./approval-delegation.controller";
import { ApprovalDelegationService } from "./approval-delegation.service";
import { ApprovalFormController } from "./approval-form.controller";
import { ApprovalFormService } from "./approval-form.service";
import { ApprovalFreezeService } from "./approval-freeze.service";
import { ApprovalProgressController } from "./approval-progress.controller";
import { ApprovalProgressService } from "./approval-progress.service";
import { ApprovalWithdrawalDispatcherService } from "./approval-withdrawal-dispatcher.service";
import { IndependentApprovalProgressService } from "./independent-approval-progress.service";
import { SpotProcurementPilotService } from "../spot-procurement/spot-procurement-pilot.service";
import { ApprovalSmsService } from "./approval-sms.service";

@Module({
  imports: [DatabaseModule, GeneralProcurementRequestNotificationModule, AuditModule, AuthModule, FileModule, SpotProcurementAccessModule],
  controllers: [ApprovalRuleAssignmentsController, ApprovalDelegationController, ApprovalFormController, ApprovalProgressController],
  providers: [ApprovalTransitionNotificationService, IndependentRejectionNotificationService, OverdueDutySmsService, DutyDigestSmsService, ApprovalRuleAssignmentsService, SpotProcurementApprovalNotificationService, ApprovalFreezeService, ApprovalDelegationService, ApprovalFormService, ProjectVisibilityService, ApprovalWithdrawalDispatcherService, ApprovalProgressService, ApprovalSmsService, IndependentApprovalProgressService, SpotProcurementPilotService],
  exports: [ApprovalTransitionNotificationService, IndependentRejectionNotificationService, OverdueDutySmsService, DutyDigestSmsService, SpotProcurementApprovalNotificationService, ApprovalSmsService, ApprovalFreezeService, ApprovalDelegationService, ApprovalFormService, ApprovalWithdrawalDispatcherService, ApprovalProgressService, IndependentApprovalProgressService, SpotProcurementPilotService]
})
export class ApprovalModule {}
