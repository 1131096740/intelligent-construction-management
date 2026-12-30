<script setup lang="ts">
import {
  isReturnToPreviousAction,
  PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE
} from "@jiangkong/shared-domain";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useAuthStore } from "../auth/auth.store";
import {
  formatBeijingNodeTimestamp,
  splitBeijingDateTime
} from "../lib/date-display";
import DutySmsStatusPanel from "./DutySmsStatusPanel.vue";
import ApprovalDocumentDownload from "./approval/ApprovalDocumentDownload.vue";
import JgActionButton from "./JgActionButton.vue";
import { fetchApprovalProgress, fetchRelatedApprovals, remindApprovalBySms, ApprovalProgressApiError, type ApprovalProgress, type ApprovalPerson } from "../api/approval-progress.api";

type DelegableMeta = {
  delegatedByName?: string | null;
  delegatorName?: string | null;
  isDelegated?: boolean | null;
};
type ApprovalPersonWithDelegation = ApprovalPerson & DelegableMeta;
type ApprovalSignatureWithDelegation = NonNullable<ApprovalProgress["nodes"][number]["signatures"]>[number] & DelegableMeta;
type ApprovalHistoryEntryWithDelegation = ApprovalProgress["history"][number] & DelegableMeta;
type ReminderAwareFlow = ApprovalProgress & {
  canInAppRemind?: boolean;
  supportsInAppReminder?: boolean;
  reminderChannels?: string[];
};
type PostApprovalBusinessType = "contract_post_approval" | "external_contract_post_approval";
type PostApprovalPreset = "inside" | "outside" | "upward";
type DisplayFlowNode = ApprovalProgress["nodes"][number] & {
  stage: "internal" | "post_approval";
  sourceFlow: ReminderAwareFlow;
  stageIndex: number;
  previewPeople?: string;
};
type ReminderMode = "sms" | "in_app" | "copy_fallback" | "disabled";

const props = withDefaults(
  defineProps<{
    instanceId?: string;
    businessType?: string;
    businessId?: string;
    documentBusinessId?: string;
    postApprovalBusinessType?: PostApprovalBusinessType;
    postApprovalPreset?: PostApprovalPreset;
    hideDocumentDownload?: boolean;
    refreshKey?: string;
    viewer?: boolean;
    fallbackToViewable?: boolean;
    presentation?: "diagram";
    autoOpenRemind?: boolean;
    collapsible?: boolean;
    defaultCollapsed?: boolean;
    sectionTitle?: string;
  }>(),
  {
    fallbackToViewable: true,
    hideDocumentDownload: false,
    autoOpenRemind: false,
    collapsible: false,
    defaultCollapsed: false,
    sectionTitle: "完整审批进度"
  }
);
const isCollapsed = ref(Boolean(props.collapsible && props.defaultCollapsed));
watch(
  () => [props.collapsible, props.defaultCollapsed] as const,
  ([collapsible, defaultCollapsed]) => {
    isCollapsed.value = Boolean(collapsible && defaultCollapsed);
  }
);
const emit = defineEmits<{
  loaded: [flow: ApprovalProgress | null];
}>();
const auth = useAuthStore();
const instanceScopedDocumentTypes = new Set<string>([
  "expense_claim",
  PAYMENT_PLAN_APPROVAL_BUSINESS_TYPE,
  "external_contract_application",
  "outbound_loan",
  "outbound_loan_write_off"
]);
const approvalDocumentInstanceId = (flow: ApprovalProgress): string | undefined =>
  instanceScopedDocumentTypes.has(flow.businessType) &&
  flow.id &&
  !flow.id.startsWith("independent:")
    ? flow.id
    : undefined;
const correctionStatuses = new Set(["rejected", "returned", "returned_to_applicant"]);
const terminalNonApprovedStatuses = new Set([
  "rejected",
  "returned",
  "returned_to_applicant",
  "withdrawn",
  "cancelled",
  "canceled",
  "voided",
  "abandoned"
]);
const progressView = () => props.viewer ? "viewable" as const : "participant" as const;
const panelRootRef = ref<HTMLElement | null>(null);
const flows = ref<ReminderAwareFlow[]>([]);
const postFlows = ref<ReminderAwareFlow[]>([]);
const documentRefreshNonce = ref(0);
const postFlow = computed<ReminderAwareFlow | null>(() => postFlows.value[0] ?? null);
const hasPrimaryFlow = computed(() => flows.value.length > 0);
const visibleFlows = computed(() =>
  flows.value.length ? flows.value.slice(0, 1) : postFlows.value.slice(0, 1)
);
const loading = ref(false);
const sending = ref(false);
const error = ref("");
const reminderNotes = ref<Record<string, string>>({});
const reminderFeedback = ref<Record<string, { theme: "success" | "info"; message: string }>>({});
const remindPopoverOpen = ref<Record<string, boolean>>({});
let generation = 0;
const requests = new Map<string, { requestId: string; reminderToken: string; recipientIds: string[] }>();
const selections = ref<Record<string, { token: string; recipientIds: string[] }>>({});
const names = (people: ApprovalPerson[] | null | undefined, fallback = "暂无有效人员") =>
  (people ?? []).map(p => p?.name).filter(Boolean).join("、") || fallback;
const delegatorNameOf = (record: DelegableMeta | null | undefined): string => {
  const raw = record?.delegatedByName ?? record?.delegatorName ?? "";
  return typeof raw === "string" ? raw.trim() : "";
};
const delegationBadgeText = (record: DelegableMeta | null | undefined): string => {
  const delegator = delegatorNameOf(record);
  if (delegator) return `受托代办 · 代 ${delegator} 审批`;
  if (record?.isDelegated) return "受托代办";
  return "";
};
const historyDelegationBadge = (entry: ApprovalHistoryEntryWithDelegation): string =>
  delegationBadgeText(entry) || delegationBadgeText(entry.actor as ApprovalPersonWithDelegation);
const nodePeopleItems = (flow: ApprovalProgress, node: ApprovalProgress["nodes"][number]): ApprovalPersonWithDelegation[] => {
  if (node.rejection) return node.rejection.actor ? [node.rejection.actor as ApprovalPersonWithDelegation] : [];
  if (flow.parallelCompletion && node.signatures?.length) return node.signatures as ApprovalSignatureWithDelegation[];
  return (node.pending.length ? node.pending : node.participants) as ApprovalPersonWithDelegation[];
};
const nodeDelegationBadges = (flow: ApprovalProgress, node: ApprovalProgress["nodes"][number]): string[] => {
  const badges = nodePeopleItems(flow, node).map(item => delegationBadgeText(item)).filter(Boolean);
  if (node.rejection) {
    const rejBadge = delegationBadgeText(node.rejection as DelegableMeta);
    if (rejBadge) badges.push(rejBadge);
  }
  return [...new Set(badges)];
};
const submissionNodeLabel = (flow: ApprovalProgress) =>
  flow.businessType === "payment_request" ? "提交付款申请" : "提交申请";
const submissionPeopleLabel = (flow: ApprovalProgress) => {
  const actualApplicant = flow.applicantName?.trim() ?? "";
  const submitter = flow.applicant?.name?.trim() ?? "";
  const handler = flow.handlerName?.trim() || submitter;
  if (actualApplicant && submitter && actualApplicant !== submitter) {
    return `${actualApplicant}（${submitter}代办）`;
  }
  if (actualApplicant && handler && actualApplicant !== handler) {
    return `${actualApplicant}（${handler}代办）`;
  }
  return actualApplicant || submitter;
};
const isActiveFlow = (flow: ApprovalProgress) => flow.status === "in_progress" || flow.status === "approval_pending";
const hasUnifiedPostApproval = (flow: ReminderAwareFlow): boolean =>
  Boolean(props.postApprovalBusinessType && hasPrimaryFlow.value && flows.value[0]?.id === flow.id);
const buildPostApprovalPreviewNodes = (
  primaryFlow: ReminderAwareFlow,
  preset: PostApprovalPreset
): DisplayFlowNode[] => {
  const previewStatus = terminalNonApprovedStatuses.has(primaryFlow.status) ? "未执行" : "未开始";
  const sealNode =
    preset === "outside"
      ? { name: "施工企业盖章（免我方用章）", previewPeople: "免我方用章" }
      : { name: "综合部确认盖章", previewPeople: "综合部主管" };
  const defs = [
    sealNode,
    { name: "上传双方签章原件", previewPeople: "项目/公司合同员" },
    { name: "合同部主管归档确认", previewPeople: "合同部主管" }
  ];
  return defs.map((item, stageIndex) => ({
    name: item.name,
    mode: "单签",
    status: previewStatus,
    participants: [],
    pending: [],
    legacyRoster: false,
    stage: "post_approval",
    sourceFlow: primaryFlow,
    stageIndex,
    previewPeople: item.previewPeople
  }));
};
const buildInternalDisplayNodes = (flow: ReminderAwareFlow): DisplayFlowNode[] =>
  (flow.nodes ?? []).map((node, stageIndex) => ({
    ...node,
    stage: "internal",
    sourceFlow: flow,
    stageIndex
  }));
const buildPostApprovalTailNodes = (flow: ReminderAwareFlow): DisplayFlowNode[] => {
  if (!hasUnifiedPostApproval(flow)) return [];
  const activePost = postFlow.value;
  if (activePost && activePost.nodes.length > 0) {
    return activePost.nodes.map((node, stageIndex) => ({
      ...node,
      stage: "post_approval",
      sourceFlow: activePost,
      stageIndex
    }));
  }
  return buildPostApprovalPreviewNodes(flow, props.postApprovalPreset ?? "inside");
};
const activeReminderFlowFor = (flow: ReminderAwareFlow): ReminderAwareFlow => {
  if (!hasUnifiedPostApproval(flow)) return flow;
  if (isActiveFlow(flow)) return flow;
  const activePost = postFlow.value;
  if (flow.status === "approved" && activePost && isActiveFlow(activePost)) return activePost;
  return activePost ?? flow;
};
const isUnifiedTerminalFlow = (flow: ReminderAwareFlow): boolean => {
  if (!hasUnifiedPostApproval(flow)) return false;
  if (isActiveFlow(flow)) return false;
  const activePost = postFlow.value;
  if (flow.status === "approved" && activePost && isActiveFlow(activePost)) return false;
  return true;
};
const isUpcomingForMe = (flow: ApprovalProgress): boolean =>
  isActiveFlow(flow) &&
  flow.myQueueStage === "upcoming_me" &&
  typeof flow.nodesAheadCount === "number" &&
  flow.nodesAheadCount > 0;
const isMyUpcomingNode = (flow: ApprovalProgress, index: number): boolean =>
  isActiveFlow(flow) &&
  typeof flow.myUpcomingNodeIndex === "number" &&
  flow.myUpcomingNodeIndex === index &&
  flow.myUpcomingNodeIndex > flow.currentNodeIndex;
const upcomingBannerFlowFor = (flow: ReminderAwareFlow): ReminderAwareFlow | null => {
  if (isUpcomingForMe(flow)) return flow;
  if (
    hasUnifiedPostApproval(flow) &&
    flow.status === "approved" &&
    postFlow.value &&
    isUpcomingForMe(postFlow.value)
  ) {
    return postFlow.value;
  }
  return null;
};
const upcomingBannerMessage = (
  primaryFlow: ReminderAwareFlow,
  targetFlow: ReminderAwareFlow,
  tailCount: number
): string => {
  const isPostStage = targetFlow.id !== primaryFlow.id;
  const internalCount =
    typeof primaryFlow.totalNodeCount === "number" && primaryFlow.totalNodeCount > 0
      ? primaryFlow.totalNodeCount
      : primaryFlow.nodes.length;
  const postCount =
    typeof targetFlow.totalNodeCount === "number" && targetFlow.totalNodeCount > 0
      ? targetFlow.totalNodeCount
      : targetFlow.nodes.length;
  const total = hasUnifiedPostApproval(primaryFlow)
    ? internalCount + (isPostStage ? postCount : tailCount)
    : internalCount;
  const currentStep = isPostStage
    ? internalCount + targetFlow.currentNodeIndex + 1
    : targetFlow.currentNodeIndex + 1;
  const stepText = total > 0 ? `第 ${currentStep}/${total} 棒` : isPostStage ? "当前办理节点" : "当前审批节点";
  const waitingTarget = targetFlow.pendingRecipients.length
    ? `等待 ${names(targetFlow.pendingRecipients)}`
    : targetFlow.currentNodeName;
  const upcomingNodeText = targetFlow.myUpcomingNodeName?.trim()
    ? `（${targetFlow.myUpcomingNodeName.trim()}）`
    : "";
  const remindHint =
    canTriggerReminder(targetFlow) && eligibleRecipients(targetFlow).length
      ? "，可点击右上角「催办」提醒当前办理人"
      : "";
  const actionVerb = isPostStage ? "办理" : "审批";
  return `当前在${stepText}（${waitingTarget}），前方还差 ${targetFlow.nodesAheadCount} 棒轮到你${actionVerb}${upcomingNodeText}；轮到前暂不可${actionVerb}${remindHint}。`;
};
const nodePeople = (flow: ApprovalProgress, node: DisplayFlowNode | ApprovalProgress["nodes"][number]) => {
  if (node.rejection) return node.rejection.actor?.name || "—";
  if (flow.parallelCompletion && node.signatures?.length) return names(node.signatures);
  const list = node.pending.length ? node.pending : node.participants;
  if (!list.length && "previewPeople" in node && node.previewPeople) {
    return node.previewPeople;
  }
  if (!list.length && node.name.includes("免我方用章")) {
    return "免我方用章";
  }
  if (!list.length && node.status === "已跳过") {
    return "未配置，已自动跳过";
  }
  return names(list, isActiveFlow(flow) ? "暂无有效人员" : "未分配审批人");
};
const time = (value: string) => splitBeijingDateTime(value)?.full ?? "—";
const formatRecordTimestamp = (value: string) => splitBeijingDateTime(value)?.full ?? "—";
const formatRecordAction = (rawAction: string): string => {
  const normalized = rawAction.trim();
  const lower = normalized.toLowerCase();
  if (lower === "approve" || lower === "approved" || normalized === "同意" || normalized === "通过" || normalized === "同意通过") {
    return "审批通过";
  }
  if (isReturnToPreviousAction(lower) || normalized.includes("退回上一")) {
    return "退回上一节点";
  }
  if (lower === "return_to_applicant" || lower === "returned" || lower === "return" || normalized === "退回" || normalized === "退回修改") {
    return "退回修改";
  }
  if (lower === "reject" || lower === "rejected" || normalized === "驳回" || normalized === "已驳回") {
    return "已驳回";
  }
  if (lower === "withdraw" || lower === "withdrawn" || normalized === "撤回") {
    return "已撤回";
  }
  if (lower === "resubmit" || lower === "re_submit" || lower === "resubmitted") {
    return "重新提交";
  }
  if (lower === "submit" || lower === "submitted" || normalized === "提交" || normalized === "提交申请") {
    return "提交申请";
  }
  if (lower === "transfer" || lower === "transfer_approval" || lower === "transferred") {
    return "转办审批";
  }
  if (lower === "delegate" || lower === "delegate_approval" || lower === "delegated") {
    return "委托代办";
  }
  if (lower === "cancel" || lower === "cancelled" || lower === "canceled" || lower === "void" || lower === "voided") {
    return "已作废";
  }
  if (lower === "abandon" || lower === "abandoned") {
    return "已放弃";
  }
  if (lower === "confirm" || lower === "confirmed") {
    return "已确认";
  }
  if (lower === "comment" || lower === "add_comment") {
    return "补充意见";
  }
  if (lower === "close" || lower === "closed" || lower === "complete" || lower === "completed") {
    return "已完成";
  }
  if (lower === "node_skipped" || lower === "skip" || lower === "skipped" || normalized === "已跳过") {
    return "已跳过";
  }
  if (lower === "auto_approve" || lower === "auto_approved") {
    return "自动通过";
  }
  if (/[\u4e00-\u9fff]/u.test(normalized) && !/[A-Za-z_]/u.test(normalized)) {
    return normalized;
  }
  return "流程处理";
};
const isNegativeRecordAction = (rawAction: string): boolean => {
  const label = formatRecordAction(rawAction);
  return label === "已驳回" || label === "退回修改" || label === "退回上一节点";
};
const formatRecordActionTheme = (
  rawAction: string
): "success" | "danger" | "warning" | "primary" | "default" => {
  const label = formatRecordAction(rawAction);
  if (label === "审批通过" || label === "自动通过" || label === "已确认" || label === "已完成") {
    return "success";
  }
  if (label === "已驳回" || label === "退回修改" || label === "退回上一节点") {
    return "danger";
  }
  if (label === "已撤回" || label === "已作废" || label === "已放弃" || label === "已跳过") {
    return "default";
  }
  if (label === "转办审批" || label === "委托代办") {
    return "warning";
  }
  return "primary";
};
const SYSTEM_DUTY_NOTIFICATION_ACTIONS = new Set([
  "已提交审批通知",
  "审批通知发送失败",
  "审批通知结果待核对",
  "审批通知已取消",
  "审批通知"
]);
const isCoreApprovalRecord = (entry: ApprovalHistoryEntryWithDelegation): boolean => {
  const trimmed = entry.action.trim();
  const lower = trimmed.toLowerCase();
  if (!lower) return false;
  return (
    lower !== "remind" &&
    trimmed !== "催办" &&
    !trimmed.includes("短信催办") &&
    !trimmed.includes("站内催办") &&
    !SYSTEM_DUTY_NOTIFICATION_ACTIONS.has(trimmed)
  );
};
const coreApprovalRecords = (flow: ApprovalProgress) =>
  (flow.history as ApprovalHistoryEntryWithDelegation[]).filter(isCoreApprovalRecord);
const mergedApprovalRecords = (flow: ReminderAwareFlow): ApprovalHistoryEntryWithDelegation[] => {
  const primaryRecords = coreApprovalRecords(flow);
  if (!hasUnifiedPostApproval(flow) || !postFlow.value) return primaryRecords;
  const combined = [...primaryRecords, ...coreApprovalRecords(postFlow.value)];
  const seenIds = new Set<string>();
  const seenSignatures = new Set<string>();
  const deduped: ApprovalHistoryEntryWithDelegation[] = [];
  for (const entry of combined) {
    const sig = `${entry.createdAt}|${entry.actor?.id ?? ""}|${entry.action}|${entry.comment ?? ""}`;
    if ((entry.id && seenIds.has(entry.id)) || seenSignatures.has(sig)) continue;
    if (entry.id) seenIds.add(entry.id);
    seenSignatures.add(sig);
    deduped.push(entry);
  }
  return deduped.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
};
const mergedReminders = (flow: ReminderAwareFlow) => {
  if (!hasUnifiedPostApproval(flow) || !postFlow.value) return flow.reminders;
  const combined = [...flow.reminders, ...postFlow.value.reminders];
  const seenIds = new Set<string>();
  const deduped = combined.filter((item) => {
    if (seenIds.has(item.id)) return false;
    seenIds.add(item.id);
    return true;
  });
  return deduped.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
};
const postApprovalSummaryText = (flow: ReminderAwareFlow): string => {
  if (!hasUnifiedPostApproval(flow) || flow.status !== "approved" || !postFlow.value) return "";
  if (isActiveFlow(postFlow.value)) {
    const waiting = postFlow.value.pendingRecipients.length
      ? ` · 等待${names(postFlow.value.pendingRecipients)}`
      : "";
    return `当前：${postFlow.value.currentNodeName}${waiting}`;
  }
  if (postFlow.value.status === "approved") {
    return "流程已完成（合同已归档生效）";
  }
  return postFlow.value.currentNodeName || "";
};
const scrollActiveNodeIntoView = () => {
  void nextTick(() => {
    const root = panelRootRef.value;
    if (!root || typeof root.querySelector !== "function") return;
    const activeEl = root.querySelector<HTMLElement>(
      '.approval-progress__nodes--diagram:not(.approval-progress__nodes--parallel) > li[data-status="处理中"]'
    );
    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
    }
  });
};
const minuteDateTime = (value: string) => {
  const parts = splitBeijingDateTime(value);
  return parts ? `${parts.date} ${parts.time.slice(0, 5)}` : "—";
};
const formatNodeTimestamp = (value: string) => formatBeijingNodeTimestamp(value);

function parallelResult(flow: ApprovalProgress) {
  if (flow.status === "approved") return "审批已通过";
  if (flow.status === "rejected") return "已驳回";
  if (flow.status === "returned" || flow.status === "returned_to_applicant") return "已驳回（退回申请人修改）";
  if (flow.status === "withdrawn") return "已撤回";
  if (flow.status === "in_progress" || flow.status === "approval_pending") {
    const counts = flow.parallelCompletion;
    if (counts) return `等待 ${counts.total - counts.completed} 项职责`;
  }
  return "本轮已结束";
}

async function fetchRelatedFlowPages(
  businessType: string,
  businessId: string,
  own: number,
  options: { silentNotFound?: boolean } = {}
): Promise<ReminderAwareFlow[]> {
  const result: ReminderAwareFlow[] = [];
  const isIgnorablePostError = (cause: unknown): boolean => {
    if (!options.silentNotFound) return false;
    const status =
      cause instanceof ApprovalProgressApiError
        ? cause.status
        : typeof cause === "object" && cause !== null && "status" in cause
          ? (cause as { status?: unknown }).status
          : undefined;
    return status === 404 || status === 403;
  };
  try {
    let cursor: string | undefined;
    do {
      const page = await fetchRelatedApprovals({ businessType, businessId, cursor, view: progressView() });
      if (own !== generation) return [];
      result.push(...(page.items as ReminderAwareFlow[]));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
  } catch (cause) {
    if (!isIgnorablePostError(cause)) throw cause;
  }
  if (!result.length && !props.viewer && props.fallbackToViewable) {
    try {
      let viewerCursor: string | undefined;
      do {
        const page = await fetchRelatedApprovals({ businessType, businessId, cursor: viewerCursor, view: "viewable" });
        if (own !== generation) return [];
        result.push(...(page.items as ReminderAwareFlow[]));
        viewerCursor = page.nextCursor ?? undefined;
      } while (viewerCursor);
    } catch {
      // Non-participants without read-only progress access keep the normal empty state.
    }
  }
  return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function load() {
  const own = ++generation;
  flows.value = [];
  postFlows.value = [];
  error.value = "";
  loading.value = true;
  try {
    let result: ReminderAwareFlow[] = [];
    let postResult: ReminderAwareFlow[] = [];
    if (props.instanceId) {
      const isFallbackStatus = (cause: unknown): boolean => {
        const status =
          cause instanceof ApprovalProgressApiError
            ? cause.status
            : typeof cause === "object" && cause !== null && "status" in cause
              ? (cause as { status?: unknown }).status
              : undefined;
        return status === 404 || status === 403;
      };
      try {
        const fetched = await fetchApprovalProgress(props.instanceId, progressView()) as ReminderAwareFlow | null | undefined;
        if (fetched) result.push(fetched);
      } catch (instanceErr) {
        if (!props.viewer && props.fallbackToViewable && isFallbackStatus(instanceErr)) {
          try {
            const fallbackFetched = await fetchApprovalProgress(props.instanceId, "viewable") as ReminderAwareFlow | null | undefined;
            if (fallbackFetched) result.push(fallbackFetched);
          } catch (viewableErr) {
            if (!isFallbackStatus(viewableErr)) throw viewableErr;
          }
        } else {
          throw instanceErr;
        }
      }
    } else if (props.businessType && props.businessId) {
      const primaryPromise = fetchRelatedFlowPages(props.businessType, props.businessId, own);
      const postPromise = props.postApprovalBusinessType
        ? fetchRelatedFlowPages(props.postApprovalBusinessType, props.businessId, own, {
            silentNotFound: true
          }).catch(() => [])
        : Promise.resolve<ReminderAwareFlow[]>([]);
      [result, postResult] = await Promise.all([primaryPromise, postPromise]);
    }
    if (own === generation) {
      for (const flow of [...result, ...postResult]) {
        const request = requests.get(flow.id);
        if (request && flow.reminders.some(reminder => reminder.id === request.requestId)) requests.delete(flow.id);
      }
      flows.value = result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      postFlows.value = postResult.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      documentRefreshNonce.value += 1;
      const firstFlow = flows.value[0] ?? null;
      const reminderTarget = firstFlow ? activeReminderFlowFor(firstFlow) : postFlows.value[0] ?? null;
      if (
        props.autoOpenRemind &&
        reminderTarget &&
        (!reminderTarget.viewerOnly || reminderTarget.canRemind) &&
        canTriggerReminder(reminderTarget) &&
        eligibleRecipients(reminderTarget).length > 0
      ) {
        remindPopoverOpen.value = { ...remindPopoverOpen.value, [reminderTarget.id]: true };
      }
      emit("loaded", firstFlow);
      scrollActiveNodeIntoView();
    }
  } catch (cause) { if (own === generation) { error.value = cause instanceof Error ? cause.message : "审批进度读取失败"; emit("loaded", null); } }
  finally { if (own === generation) loading.value = false; }
}

function isOwnPendingDuty(flow: ApprovalProgress, node: ApprovalProgress["nodes"][number]) {
  return !flow.viewerOnly && flow.canHandle && node.pending.some(person => person.id === auth.user?.id);
}

function isOwnCorrection(flow: ApprovalProgress) {
  return !flow.viewerOnly && correctionStatuses.has(flow.status) && flow.applicant?.id === auth.user?.id;
}

function eligibleRecipients(flow: ReminderAwareFlow) {
  const target = activeReminderFlowFor(flow);
  return target.remindableRecipients ?? target.pendingRecipients;
}

function recipientLabel(flow: ReminderAwareFlow, user: ApprovalPerson) {
  const target = activeReminderFlowFor(flow);
  const duties = [...new Set(
    target.nodes
      .filter(node => node.pending.some(person => person.id === user.id))
      .map(node => node.name.trim())
      .filter(name => Boolean(name) && name !== user.name.trim())
  )];
  return duties.length ? `${user.name}（${duties.join("、")}）` : user.name;
}

function reminderSummaryRecipient(flow: ReminderAwareFlow, user: ApprovalPerson) {
  return eligibleRecipients(flow).length > 1 ? recipientLabel(flow, user) : user.name;
}

function selectedRecipients(flow: ReminderAwareFlow) {
  const target = activeReminderFlowFor(flow);
  const eligible = eligibleRecipients(target);
  const selection = selections.value[target.id];
  if (selection?.token === target.reminderToken) {
    return eligible.filter(user => selection.recipientIds.includes(user.id));
  }
  // 单人默认选中以便一键催办；多人默认不勾选，避免误群发。
  return eligible.length === 1 ? eligible : [];
}

function selectRecipients(flow: ReminderAwareFlow, values: Array<string | number>) {
  const target = activeReminderFlowFor(flow);
  selections.value[target.id] = { token: target.reminderToken, recipientIds: values.map(String) };
}

function isSmsUnavailableReason(reason: string | null | undefined): boolean {
  return Boolean(reason && /短信服务尚未启用|短信.*未配置|短信.*不可用|未启用短信/.test(reason));
}

function resolveSingleFlowReminderMode(flow: ReminderAwareFlow): ReminderMode {
  if (flow.viewerOnly && !flow.canRemind) return "disabled";
  if (flow.canRemind && (flow.remindableRecipients ?? flow.pendingRecipients).length) {
    if (flow.remindChannel === "in_app") return "in_app";
    return "sms";
  }
  if (flow.viewerOnly) return "disabled";
  if (!isActiveFlow(flow) || !(flow.remindableRecipients ?? flow.pendingRecipients).length || cooldownSeconds(flow.nextRemindAt) > 0) {
    return "disabled";
  }
  if (isSmsUnavailableReason(flow.reminderUnavailableReason)) return "copy_fallback";
  return "disabled";
}

function reminderMode(flow: ReminderAwareFlow): ReminderMode {
  if (isUnifiedTerminalFlow(flow)) return "disabled";
  return resolveSingleFlowReminderMode(activeReminderFlowFor(flow));
}

function canTriggerReminder(flow: ReminderAwareFlow): boolean {
  return reminderMode(flow) !== "disabled";
}

function remindConfirmText(flow: ReminderAwareFlow): string {
  const mode = reminderMode(flow);
  if (mode === "in_app") return "发送站内催办";
  if (mode === "copy_fallback") return "复制催办提醒";
  return "立即发送短信";
}

function remindHintText(flow: ReminderAwareFlow): string {
  const mode = reminderMode(flow);
  const isMulti = eligibleRecipients(flow).length > 1;
  if (mode === "sms") {
    return isMulti
      ? "请先勾选需要催办的待处理人（默认不勾选，避免误群发）；同节点短信催办冷却期为 5 分钟。"
      : "确认后将立即发送催办短信，同节点短信催办冷却期为 5 分钟。";
  }
  if (mode === "in_app") {
    return isMulti
      ? "请先勾选需要催办的待处理人（默认不勾选，避免误群发）；同节点站内催办冷却期为 10 分钟。"
      : "确认后将立即发送站内催办提醒，同节点站内催办冷却期为 10 分钟。";
  }
  return isMulti
    ? "请先勾选需要提醒的待处理人（默认不勾选，避免误群发）。"
    : "当前未启用短信服务，点击后可复制催办内容手动发送。";
}

function buildFallbackReminderText(flow: ReminderAwareFlow, recipients: ApprovalPerson[], note: string): string {
  const recipientNames = recipients.map(user => user.name).join("、");
  const currentUrl = typeof window !== "undefined" && window.location ? window.location.href : "";
  const parts = [
    `【审批催办】${flow.title}（${flow.businessCode}）`,
    `当前节点：${flow.currentNodeName}`,
    `请 ${recipientNames} 及时办理`
  ];
  if (note) parts.push(`留言：${note}`);
  if (currentUrl) parts.push(`办理链接：${currentUrl}`);
  return parts.join("；");
}

async function copyReminderMessage(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

class ReminderStateChangedError extends Error {}

async function sendReminderWithCapability(
  instanceId: string,
  requestId: string,
  reminderToken: string,
  recipientIds: string[],
  note: string | undefined,
  view: "participant" | "viewable"
) {
  const capability = (await fetchApprovalProgress(instanceId, view)) as ReminderAwareFlow;
  const operationAllowed = capability.canRemind;
  if (!operationAllowed) throw new ReminderStateChangedError("审批状态已变化，请刷新进度");
  // Keep the recipient version confirmed on screen; the POST rejects any intervening change.
  return remindApprovalBySms(instanceId, requestId, reminderToken, recipientIds, note);
}

async function remind(sourceFlow: ReminderAwareFlow) {
  const flow = activeReminderFlowFor(sourceFlow);
  const mode = reminderMode(sourceFlow);
  if (sending.value || (flow.viewerOnly && !flow.canRemind) || mode === "disabled") return;
  const recipients = selectedRecipients(sourceFlow);
  const recipientIds = recipients.map(user => user.id);
  if (!recipientIds.length) return;
  remindPopoverOpen.value = { ...remindPopoverOpen.value, [flow.id]: false };
  const note = (reminderNotes.value[flow.id] ?? "").trim();
  const recipientNames = recipients.map(user => user.name).join("、");
  if (mode === "copy_fallback") {
    const content = buildFallbackReminderText(flow, recipients, note);
    const copied = await copyReminderMessage(content);
    reminderFeedback.value = {
      ...reminderFeedback.value,
      [flow.id]: {
        theme: copied ? "success" : "info",
        message: copied
          ? `已复制催办提醒给${recipientNames}${note ? `（留言：${note}）` : ""}，可直接粘贴发送。`
          : `当前未启用短信服务，请手动复制发送：${content}`
      }
    };
    reminderNotes.value = { ...reminderNotes.value, [flow.id]: "" };
    return;
  }
  const own = generation;
  sending.value = true;
  error.value = "";
  // Retain the key on network failure, so retrying an uncertain response cannot send again.
  const request = requests.get(flow.id) ?? { requestId: crypto.randomUUID(), reminderToken: flow.reminderToken, recipientIds };
  requests.set(flow.id, request);
  try {
    const result = (await sendReminderWithCapability(
      flow.id,
      request.requestId,
      request.reminderToken,
      request.recipientIds,
      note || undefined,
      flow.viewerOnly || props.viewer ? "viewable" : "participant"
    )) as ReminderAwareFlow;
    if (result.reminders.some(reminder => reminder.id === request.requestId)) requests.delete(flow.id);
    if (own === generation) {
      flows.value = flows.value.map(item => item.id === result.id ? result : item);
      postFlows.value = postFlows.value.map(item => item.id === result.id ? result : item);
      reminderFeedback.value = {
        ...reminderFeedback.value,
        [flow.id]: {
          theme: "success",
          message: `${mode === "in_app" ? "已发送站内催办" : "已发送催办短信"}给${recipientNames}${note ? `（备注：${note}）` : ""}。`
        }
      };
      reminderNotes.value = { ...reminderNotes.value, [flow.id]: "" };
    }
  } catch (cause) {
    if (cause instanceof ReminderStateChangedError) {
      // Cooldown may belong to this uncertain request. Refresh before deciding whether its key can be cleared.
      await load();
      return;
    }
    // A conflict rejects the reservation. A network/server error can follow a send, so retain that key.
    if (cause instanceof ApprovalProgressApiError && cause.status === 409) requests.delete(flow.id);
    if (own === generation) error.value = cause instanceof Error ? cause.message : "催办结果待确认，请刷新查看记录";
  } finally { sending.value = false; }
}

const nowMs = ref(Date.now());
let cooldownTimer: ReturnType<typeof setInterval> | null = null;

function remindDisabledReason(sourceFlow: ReminderAwareFlow): string {
  if (sending.value) return "正在发送催办提醒，请稍候";
  const flow = activeReminderFlowFor(sourceFlow);
  if (isUnifiedTerminalFlow(sourceFlow) && !isActiveFlow(flow)) {
    return "流程已结束";
  }
  if (!canTriggerReminder(sourceFlow)) {
    if (flow.reminderUnavailableReason) {
      const remaining = cooldownSeconds(flow.nextRemindAt);
      return remaining > 0
        ? `${flow.reminderUnavailableReason}（约 ${remaining} 秒后可再催办）`
        : flow.reminderUnavailableReason;
    }
    const remaining = cooldownSeconds(flow.nextRemindAt);
    if (remaining > 0) return `催办冷却中，请约 ${remaining} 秒后再试`;
    return "当前审批状态暂不支持催办提醒";
  }
  if (!eligibleRecipients(sourceFlow).length) {
    return "当前节点暂无可催办的待处理人";
  }
  return "";
}

function reminderFeedbackFor(flow: ReminderAwareFlow) {
  const target = activeReminderFlowFor(flow);
  return reminderFeedback.value[target.id] ?? reminderFeedback.value[flow.id] ?? null;
}

function serialNodesFor(flow: ReminderAwareFlow): DisplayFlowNode[] {
  const internalNodes = buildInternalDisplayNodes(flow);
  if (flow.parallelCompletion) return internalNodes;
  return [...internalNodes, ...buildPostApprovalTailNodes(flow)];
}

function stopCooldownTimer() {
  if (cooldownTimer !== null) {
    clearInterval(cooldownTimer);
    cooldownTimer = null;
  }
}

function cooldownSeconds(nextRemindAt: string | null | undefined) {
  if (!nextRemindAt) return 0;
  const target = Date.parse(nextRemindAt);
  if (Number.isNaN(target)) return 0;
  return Math.max(0, Math.ceil((target - nowMs.value) / 1000));
}

function hasAnyActiveCooldown() {
  return [...flows.value, ...postFlows.value].some(
    flow => (!flow.viewerOnly || Boolean(flow.nextRemindAt)) && cooldownSeconds(flow.nextRemindAt) > 0
  );
}

function syncCooldownTimer() {
  nowMs.value = Date.now();
  if (!hasAnyActiveCooldown()) {
    stopCooldownTimer();
    return;
  }
  if (cooldownTimer === null) {
    cooldownTimer = setInterval(() => {
      nowMs.value = Date.now();
      if (!hasAnyActiveCooldown()) {
        stopCooldownTimer();
      }
    }, 1000);
  }
}

watch([flows, postFlows], () => { syncCooldownTimer(); });
onBeforeUnmount(() => { stopCooldownTimer(); });

watch(() => [props.instanceId, props.businessType, props.businessId, props.postApprovalBusinessType], () => {
  reminderFeedback.value = {};
});
watch(() => [props.instanceId, props.businessType, props.businessId, props.postApprovalBusinessType, props.postApprovalPreset, props.refreshKey, props.viewer, props.fallbackToViewable], () => { void load(); }, { immediate: true });
</script>

<template>
  <section
    ref="panelRootRef"
    class="approval-progress"
    :aria-label="sectionTitle"
  >
    <div class="approval-progress__head">
      <h2>{{ sectionTitle }}</h2>
      <t-space size="small">
        <t-button
          v-if="collapsible"
          variant="text"
          :aria-expanded="!isCollapsed"
          @click="isCollapsed = !isCollapsed"
        >
          {{ isCollapsed ? "展开进度" : "收起进度" }}
        </t-button>
        <!-- ui-rules-ignore: async-status-poll; 审批并发状态核对与 e2e/approval-progress.e2e.ts 强依赖手动拉取最新进度 -->
        <t-button
          v-if="!collapsible || !isCollapsed"
          variant="text"
          :loading="loading"
          :disabled="sending"
          @click="load"
        >
          刷新进度
        </t-button>
      </t-space>
    </div>
    <p
      v-if="collapsible && isCollapsed"
      class="approval-progress__serial-meta"
    >
      {{ visibleFlows[0] ? `${visibleFlows[0].title} · ${visibleFlows[0].currentNodeName}（历史阶段已默认折叠，点击展开查看完整签批记录）` : "该历史阶段审批进度已默认折叠，点击右上角展开查看。" }}
    </p>
    <template v-else>
    <t-alert
      v-if="error"
      theme="error"
      :message="error"
    />
    <p v-if="loading">
      正在读取审批进度…
    </p>
    <p v-else-if="!visibleFlows.length && !error">
      暂无已提交且与你相关的审批流程。
    </p>
    <template
      v-for="flow in visibleFlows"
      :key="flow.id"
    >
      <article
        class="approval-progress__flow"
        :class="{
          'approval-progress__flow--parallel': flow.parallelCompletion
        }"
        :style="flow.parallelCompletion ? { '--approval-duty-count': flow.nodes.length } : undefined"
      >
      <header class="approval-progress__flow-head">
        <div class="approval-progress__flow-title">
          <h3>{{ flow.title }} · {{ flow.businessCode }}</h3>
        </div>
        <div class="approval-progress__flow-actions">
          <template v-if="!hideDocumentDownload">
            <ApprovalDocumentDownload
              v-if="flow.businessType && (props.documentBusinessId || flow.businessId)"
              :business-type="flow.businessType"
              :business-id="props.documentBusinessId || flow.businessId"
              :approval-instance-id="approvalDocumentInstanceId(flow)"
              :refresh-key="`${flow.id}:${flow.status}:${flow.currentNodeIndex}:${flow.history.length}:${props.refreshKey ?? ''}:${documentRefreshNonce}`"
            />
          </template>
          <t-popconfirm
            v-if="!activeReminderFlowFor(flow).viewerOnly || activeReminderFlowFor(flow).canRemind"
            placement="bottom-right"
            :visible="autoOpenRemind ? Boolean(remindPopoverOpen[activeReminderFlowFor(flow).id]) : undefined"
            :disabled="!canTriggerReminder(flow) || !eligibleRecipients(flow).length || sending"
            :confirm-btn="{ content: remindConfirmText(flow), disabled: !canTriggerReminder(flow) || !selectedRecipients(flow).length || sending }"
            @visible-change="(next: boolean) => { if (autoOpenRemind) remindPopoverOpen[activeReminderFlowFor(flow).id] = next; }"
            @confirm="remind(flow)"
          >
            <template #content>
              <div class="approval-progress__remind-content">
                <p v-if="selectedRecipients(flow).length && reminderMode(flow) === 'sms'">将立即向{{ selectedRecipients(flow).map(user => reminderSummaryRecipient(flow, user)).join('、') }}发送催办短信？</p>
                <p v-else-if="selectedRecipients(flow).length && reminderMode(flow) === 'in_app'">将向{{ selectedRecipients(flow).map(user => reminderSummaryRecipient(flow, user)).join('、') }}发送站内催办提醒？</p>
                <p v-else-if="selectedRecipients(flow).length && reminderMode(flow) === 'copy_fallback'">当前未启用短信服务，点击后将生成并复制催办内容供发给{{ selectedRecipients(flow).map(user => reminderSummaryRecipient(flow, user)).join('、') }}。</p>
                <p v-else>请至少勾选一位需要催办的待处理人</p>
                <p class="approval-progress__remind-hint">
                  {{ remindHintText(flow) }}
                </p>
                <t-checkbox-group
                  v-if="canTriggerReminder(flow) && eligibleRecipients(flow).length > 1"
                  :value="selectedRecipients(flow).map(user => user.id)"
                  :options="eligibleRecipients(flow).map(user => ({label: recipientLabel(flow, user), value: user.id}))"
                  :disabled="sending"
                  aria-label="选择催办对象"
                  @change="selectRecipients(flow, $event)"
                />
                <t-textarea
                  v-if="canTriggerReminder(flow)"
                  :value="reminderNotes[activeReminderFlowFor(flow).id] ?? ''"
                  class="approval-progress__remind-note"
                  :maxlength="100"
                  :autosize="{ minRows: 2, maxRows: 3 }"
                  :disabled="sending"
                  placeholder="可选：附带简短催办留言（如：节点紧张，请优先审核）"
                  @change="reminderNotes[activeReminderFlowFor(flow).id] = String($event ?? '')"
                />
              </div>
            </template>
            <JgActionButton
              theme="primary"
              variant="outline"
              :disabled="!canTriggerReminder(flow) || !eligibleRecipients(flow).length || sending"
              :disabled-reason="remindDisabledReason(flow)"
              :loading="sending"
            >
              {{ reminderMode(flow) === 'in_app' ? '站内催办' : reminderMode(flow) === 'copy_fallback' ? '催办提醒' : '短信催办' }}
            </JgActionButton>
          </t-popconfirm>
        </div>
        <p v-if="(!activeReminderFlowFor(flow).viewerOnly || activeReminderFlowFor(flow).canRemind || Boolean(activeReminderFlowFor(flow).nextRemindAt)) && activeReminderFlowFor(flow).reminderUnavailableReason" class="approval-progress__remind-status">
          {{ activeReminderFlowFor(flow).reminderUnavailableReason }}<span v-if="activeReminderFlowFor(flow).nextRemindAt">（下次可催办：{{ time(activeReminderFlowFor(flow).nextRemindAt!) }}<template v-if="cooldownSeconds(activeReminderFlowFor(flow).nextRemindAt) > 0">，约 {{ cooldownSeconds(activeReminderFlowFor(flow).nextRemindAt) }} 秒后</template>）</span>
        </p>
        <t-alert
          v-if="reminderFeedbackFor(flow)"
          class="approval-progress__feedback"
          :theme="reminderFeedbackFor(flow)!.theme"
          :message="reminderFeedbackFor(flow)!.message"
        />
      </header>
      <t-alert
        v-if="upcomingBannerFlowFor(flow)"
        class="approval-progress__upcoming-banner"
        data-testid="approval-progress-upcoming-banner"
        theme="info"
        :message="upcomingBannerMessage(flow, upcomingBannerFlowFor(flow)!, buildPostApprovalTailNodes(flow).length)"
      />
      <p v-if="flow.viewerOnly && (!hasUnifiedPostApproval(flow) || !postFlow || postFlow.viewerOnly)">
        {{ activeReminderFlowFor(flow).canRemind ? "你当前仅有查看与催办权限，无法办理审批。" : "你当前只有查看权。" }}
      </p>
      <template v-if="flow.parallelCompletion">
        <div class="approval-progress__parallel-caption">
          <strong>并签审批</strong>
          <div class="approval-progress__parallel-completion">
            <progress :value="flow.parallelCompletion.completed" :max="flow.parallelCompletion.total" aria-label="已通过职责数" />
            <span>{{ flow.parallelCompletion.completed }} / {{ flow.parallelCompletion.total }} 已通过</span>
            <span v-if="postApprovalSummaryText(flow)" class="approval-progress__post-summary">{{ postApprovalSummaryText(flow) }}</span>
          </div>
        </div>
      </template>
      <template v-else>
        <div class="approval-progress__serial-caption">
          <span class="approval-progress__serial-meta">{{ flow.projectName }} · {{ submissionPeopleLabel(flow) }}发起 · {{ time(flow.createdAt) }}</span>
          <span class="approval-progress__serial-current">
            <template v-if="postApprovalSummaryText(flow)">
              <strong>{{ postApprovalSummaryText(flow) }}</strong>
            </template>
            <template v-else>
              <strong><template v-if="isActiveFlow(flow)">当前：</template>{{ flow.currentNodeName }}</strong><template v-if="isActiveFlow(flow) && flow.pendingRecipients.length"> · 等待{{ names(flow.pendingRecipients) }}</template>
            </template>
          </span>
        </div>
      </template>
      <div
        class="approval-progress__map"
        :class="{
          'approval-progress__map--row': flow.parallelCompletion && flow.nodes.length <= 7
        }"
      >
        <p v-if="flow.parallelCompletion" class="approval-progress__parallel-endpoint approval-progress__parallel-start">
          <strong>{{ submissionNodeLabel(flow) }}</strong>
          <span>{{ submissionPeopleLabel(flow) }} · {{ flow.projectName }} · <time :datetime="flow.createdAt" :title="time(flow.createdAt)">{{ minuteDateTime(flow.createdAt) }}</time></span>
        </p>
        <ol
          class="approval-progress__nodes approval-progress__nodes--diagram"
          :class="{
            'approval-progress__nodes--parallel': flow.parallelCompletion
          }"
          aria-label="审批流程图"
        >
          <li
            v-if="!flow.parallelCompletion"
            class="approval-progress__submission-node"
            data-status="已提交"
          >
            <strong>{{ submissionNodeLabel(flow) }}</strong>
            <p class="approval-progress__node-people">
              {{ submissionPeopleLabel(flow) }}
            </p>
            <div class="approval-progress__node-footer">
              <span class="approval-progress__node-status">已提交</span>
              <time
                class="approval-progress__signed-time"
                :datetime="flow.createdAt"
                :title="time(flow.createdAt)"
              >{{ formatNodeTimestamp(flow.createdAt) }}</time>
            </div>
          </li>
          <li
            v-for="(node, index) in serialNodesFor(flow)"
            :key="`${node.stage}-${node.stageIndex}-${index}`"
            :data-status="node.status"
            :data-stage="node.stage === 'post_approval' ? 'post_approval' : undefined"
            :data-upcoming-me="isMyUpcomingNode(node.sourceFlow, node.stageIndex) ? 'true' : undefined"
            :class="{
              'approval-progress__node--upcoming-me': isMyUpcomingNode(node.sourceFlow, node.stageIndex),
              'approval-progress__node--post-approval': node.stage === 'post_approval'
            }"
            :aria-current="!flow.parallelCompletion && node.status === '处理中' ? 'step' : undefined"
          >
            <strong>{{ node.name }}</strong>
            <span
              v-if="isMyUpcomingNode(node.sourceFlow, node.stageIndex)"
              class="approval-progress__upcoming-badge"
            >{{ node.stage === 'post_approval' ? '将由你办理' : '将由你审批' }}</span>
            <p v-if="node.rejection" class="approval-progress__node-people">
              {{ node.rejection.actor?.name || "—" }}
            </p>
            <p v-else-if="node.signatures?.length" class="approval-progress__node-people">
              {{ names(node.signatures) }}
            </p>
            <p v-else class="approval-progress__node-people">
              <template v-if="node.mode === '会签' || node.participants.length > 1">{{ node.mode }} · </template>
              {{ nodePeople(node.sourceFlow, node) }}
            </p>
            <div
              v-if="nodeDelegationBadges(node.sourceFlow, node).length"
              class="approval-progress__delegation-row"
            >
              <t-tag
                v-for="badge in nodeDelegationBadges(node.sourceFlow, node)"
                :key="badge"
                size="small"
                theme="warning"
                variant="light"
                class="approval-progress__delegation-badge"
              >
                {{ badge }}
              </t-tag>
            </div>
            <template v-if="flow.parallelCompletion">
              <span class="approval-progress__node-status">{{ node.status === '处理中' ? '待审批' : node.status }}</span>
              <p v-if="node.rejection" class="approval-progress__signed-time">
                <time :datetime="node.rejection.actedAt" :title="time(node.rejection.actedAt)">{{ formatNodeTimestamp(node.rejection.actedAt) }}</time>
              </p>
              <p v-else-if="node.signatures?.length" class="approval-progress__signed-time">
                <template v-for="(signature, signatureIndex) in node.signatures" :key="signature.id">
                  <span v-if="signatureIndex" aria-hidden="true">、</span><time :datetime="signature.signedAt" :title="time(signature.signedAt)">{{ formatNodeTimestamp(signature.signedAt) }}</time>
                </template>
              </p>
            </template>
            <div v-else class="approval-progress__node-footer">
              <span class="approval-progress__node-status">{{ node.status === '处理中' ? '当前办理' : node.status }}</span>
              <time
                v-if="node.rejection"
                class="approval-progress__signed-time"
                :datetime="node.rejection.actedAt"
                :title="time(node.rejection.actedAt)"
              >{{ formatNodeTimestamp(node.rejection.actedAt) }}</time>
              <span
                v-else-if="node.signatures?.length"
                class="approval-progress__signed-time"
              >
                <template v-for="(signature, signatureIndex) in node.signatures" :key="signature.id">
                  <span v-if="signatureIndex" aria-hidden="true">、</span><time :datetime="signature.signedAt" :title="time(signature.signedAt)">{{ formatNodeTimestamp(signature.signedAt) }}</time>
                </template>
              </span>
            </div>
            <p v-if="node.rejection?.comment" class="approval-progress__rejection-comment">
              驳回意见：{{ node.rejection.comment }}
            </p>
            <DutySmsStatusPanel
              v-if="node.stage === 'internal' && flow.businessType === 'expense_claim' && isOwnPendingDuty(flow, node)"
              domain="expense-claim-approvals"
              :business-id="flow.businessId"
              :expected-approval-instance-id="flow.id"
              :duty-key="String(node.stageIndex)"
              :label="`${node.name}待办短信`"
              only-on-error
            />
          </li>
        </ol>
        <p
          v-if="flow.parallelCompletion"
          class="approval-progress__parallel-endpoint approval-progress__parallel-result"
          :data-approved="flow.status === 'approved' || undefined"
          :data-rejected="correctionStatuses.has(flow.status) || undefined"
        >
          <strong>本轮结果</strong> · {{ parallelResult(flow) }}
        </p>
        <div
          v-if="flow.parallelCompletion && buildPostApprovalTailNodes(flow).length"
          class="approval-progress__parallel-post"
        >
          <ol
            class="approval-progress__nodes approval-progress__nodes--diagram approval-progress__post-tail"
            aria-label="批后签署归档节点"
          >
            <li
              v-for="node in buildPostApprovalTailNodes(flow)"
              :key="`post-${node.stageIndex}`"
              data-stage="post_approval"
              :data-status="node.status"
              :data-upcoming-me="isMyUpcomingNode(node.sourceFlow, node.stageIndex) ? 'true' : undefined"
              :class="{
                'approval-progress__node--upcoming-me': isMyUpcomingNode(node.sourceFlow, node.stageIndex),
                'approval-progress__node--post-approval': true
              }"
              :aria-current="node.status === '处理中' ? 'step' : undefined"
            >
              <strong>{{ node.name }}</strong>
              <span
                v-if="isMyUpcomingNode(node.sourceFlow, node.stageIndex)"
                class="approval-progress__upcoming-badge"
              >将由你办理</span>
              <p v-if="node.rejection" class="approval-progress__node-people">
                {{ node.rejection.actor?.name || "—" }}
              </p>
              <p v-else-if="node.signatures?.length" class="approval-progress__node-people">
                {{ names(node.signatures) }}
              </p>
              <p v-else class="approval-progress__node-people">
                <template v-if="node.mode === '会签' || node.participants.length > 1">{{ node.mode }} · </template>
                {{ nodePeople(node.sourceFlow, node) }}
              </p>
              <div class="approval-progress__node-footer">
                <span class="approval-progress__node-status">{{ node.status === '处理中' ? '当前办理' : node.status }}</span>
                <time
                  v-if="node.rejection"
                  class="approval-progress__signed-time"
                  :datetime="node.rejection.actedAt"
                  :title="time(node.rejection.actedAt)"
                >{{ formatNodeTimestamp(node.rejection.actedAt) }}</time>
                <span
                  v-else-if="node.signatures?.length"
                  class="approval-progress__signed-time"
                >
                  <template v-for="(signature, signatureIndex) in node.signatures" :key="signature.id">
                    <span v-if="signatureIndex" aria-hidden="true">、</span><time :datetime="signature.signedAt" :title="time(signature.signedAt)">{{ formatNodeTimestamp(signature.signedAt) }}</time>
                  </template>
                </span>
              </div>
              <p v-if="node.rejection?.comment" class="approval-progress__rejection-comment">
                驳回意见：{{ node.rejection.comment }}
              </p>
            </li>
          </ol>
        </div>
      </div>
      <DutySmsStatusPanel
        v-if="flow.businessType === 'expense_claim' && isOwnCorrection(flow)"
        domain="expense-claim-approvals"
        :business-id="flow.businessId"
        :expected-approval-instance-id="flow.id"
        label="退回修改短信"
        only-on-error
      />
      <section
        v-if="mergedApprovalRecords(flow).length"
        class="approval-progress__records"
        :aria-label="hasUnifiedPostApproval(flow) ? '审批与流转记录' : '审批记录'"
      >
        <h4 class="approval-progress__records-title">
          {{ hasUnifiedPostApproval(flow) ? '审批与流转记录' : '审批记录' }}
        </h4>
        <ul class="approval-progress__records-list">
          <li
            v-for="entry in mergedApprovalRecords(flow)"
            :key="entry.id"
            class="approval-progress__record-item"
            :class="{ 'approval-progress__record-item--rejected': isNegativeRecordAction(entry.action) }"
          >
            <div class="approval-progress__record-head">
              <strong class="approval-progress__record-actor">{{ entry.actor?.name || "—" }}</strong>
              <t-tag
                size="small"
                variant="light"
                :theme="formatRecordActionTheme(entry.action)"
                class="approval-progress__record-action"
              >
                {{ formatRecordAction(entry.action) }}
              </t-tag>
              <t-tag
                v-if="historyDelegationBadge(entry)"
                size="small"
                theme="warning"
                variant="light"
                class="approval-progress__delegation-badge"
              >
                {{ historyDelegationBadge(entry) }}
              </t-tag>
              <time
                class="approval-progress__record-time"
                :datetime="entry.createdAt"
              >{{ formatRecordTimestamp(entry.createdAt) }}</time>
            </div>
            <p
              v-if="entry.comment"
              class="approval-progress__record-comment jg-readable-prose"
              :class="{ 'approval-progress__record-comment--rejected': isNegativeRecordAction(entry.action) }"
            >
              {{ entry.comment }}
            </p>
          </li>
        </ul>
      </section>
      <details
        v-if="mergedReminders(flow).length"
      >
        <summary>催办记录</summary>
        <ul>
          <li
            v-for="entry in mergedReminders(flow)"
            :key="entry.id"
          >
            {{ time(entry.createdAt) }} ·
            <t-tag
              size="small"
              :theme="entry.channel === 'in_app' ? 'warning' : 'primary'"
              variant="light-outline"
              class="approval-progress__delegation-badge"
            >
              {{ entry.channel === 'in_app' ? '站内' : '短信' }}
            </t-tag>
            {{ entry.actor?.name || "—" }}催办{{ names(entry.recipients) }}
            <p
              v-if="entry.note"
              class="approval-progress__remind-record-note"
            >
              留言：{{ entry.note }}
            </p>
            <p v-if="entry.pending">
              发送结果待确认，请勿重复发送。
            </p>
            <p
              v-for="result in entry.results"
              :key="result.userId"
            >
              {{ entry.recipients.find(p => p.id === result.userId)?.name }}：{{ result.message }}
            </p>
          </li>
        </ul>
      </details>
      </article>
    </template>
    </template>
  </section>
</template>

<style scoped>
.approval-progress { display: grid; gap: var(--jg-space-lg); min-width: 0; padding: var(--jg-space-lg-plus) var(--jg-space-xl); background: var(--jg-color-bg-panel); border: var(--jg-border-width-base) solid var(--jg-color-border); border-radius: var(--jg-radius-panel); overflow-wrap: anywhere; }
.approval-progress__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--jg-space-sm); padding-bottom: var(--jg-space-md); border-bottom: var(--jg-border-width-base) solid var(--jg-color-border); }
.approval-progress__head h2 { margin: 0; font-size: var(--jg-font-size-section-title); font-weight: var(--jg-font-weight-semibold); color: var(--jg-color-text-primary); }
.approval-progress__flow { container: approval-flow / inline-size; min-width: 0; padding-top: var(--jg-space-md); border-top: var(--jg-border-width-base) solid var(--jg-color-border); }
.approval-progress__flow:first-of-type { padding-top: 0; border-top: 0; }
.approval-progress__flow-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  margin-block: var(--jg-space-md);
}
.approval-progress__flow-head h3 { margin: 0; }
.approval-progress__flow-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
}
.approval-progress__rounds-toggle {
  display: flex;
  align-items: center;
  padding-top: var(--jg-space-sm);
  border-top: var(--jg-border-width-base) dashed var(--jg-color-border);
}
.approval-progress__flow--historical {
  background: var(--jg-color-bg-muted);
  padding: var(--jg-space-md);
  border-radius: var(--jg-radius-panel);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
}
.approval-progress__flow--collapsed {
  display: none;
}
.approval-progress__delegation-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
  grid-column: 1 / -1;
}
.approval-progress__delegation-badge {
  margin-inline: var(--jg-space-xs);
}
.approval-progress__feedback {
  flex-basis: 100%;
}
.approval-progress__upcoming-banner {
  margin-bottom: var(--jg-space-md);
}
.approval-progress__nodes--diagram > li.approval-progress__node--upcoming-me {
  border-style: dashed;
  border-color: var(--jg-color-brand);
  background: var(--jg-color-bg-brand-soft);
}
.approval-progress__upcoming-badge {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  padding: 0 var(--jg-space-sm);
  border: var(--jg-border-width-base) dashed var(--jg-color-brand);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-surface);
  color: var(--jg-color-brand);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
  white-space: nowrap;
}
.approval-progress__remind-note {
  margin-top: var(--jg-space-sm);
}
.approval-progress__remind-record-note {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.approval-progress__flow-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
}
.approval-progress__remind-content { max-inline-size: min(20rem, 70vw); }
.approval-progress__remind-content p { margin: 0 0 var(--jg-space-sm); }
.approval-progress__remind-content .approval-progress__remind-hint {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
}
.approval-progress__remind-content :deep(.t-checkbox-group) { display: grid; gap: var(--jg-space-xs); }
.approval-progress .approval-progress__remind-status {
  flex-basis: 100%;
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.approval-progress__nodes { display: grid; gap: var(--jg-space-md); margin: 0; padding: 0; list-style: none; }
.approval-progress__nodes--diagram {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(11rem, 1fr);
  gap: var(--jg-space-xl);
  overflow-x: auto;
}
.approval-progress__nodes--diagram > li {
  position: relative;
  min-width: 0;
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}
.approval-progress__nodes--diagram:not(.approval-progress__nodes--parallel) > li {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: var(--jg-space-xs);
}
.approval-progress__nodes--diagram:not(.approval-progress__nodes--parallel) > li > strong {
  font-size: var(--jg-font-size-subtitle);
  color: var(--jg-color-text-primary);
}
.approval-progress__node-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  margin-top: var(--jg-space-xs);
}
.approval-progress__node-footer .approval-progress__signed-time {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums lining-nums;
  white-space: nowrap;
}
.approval-progress__records {
  margin-top: var(--jg-space-md);
  padding-top: var(--jg-space-md);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}
.approval-progress__records-title {
  margin: 0 0 var(--jg-space-sm);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
}
.approval-progress__records-list {
  display: grid;
  gap: var(--jg-space-md);
  margin: 0;
  padding: 0;
  list-style: none;
}
.approval-progress__record-item {
  display: grid;
  gap: var(--jg-space-xs);
  padding-bottom: var(--jg-space-sm);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
}
.approval-progress__record-item:last-child {
  padding-bottom: 0;
  border-bottom: 0;
}
.approval-progress__record-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  line-height: var(--jg-line-height-compact);
}
.approval-progress__record-actor {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-compact);
  font-weight: var(--jg-font-weight-semibold);
}
.approval-progress__record-time {
  margin-inline-start: auto;
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums lining-nums;
  white-space: nowrap;
}
.approval-progress .approval-progress__record-comment {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-relaxed);
  max-inline-size: var(--jg-layout-readable-line);
  overflow-wrap: break-word;
}
.approval-progress .approval-progress__record-comment--rejected {
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border-inline-start: var(--jg-border-width-accent) solid var(--jg-color-danger);
  border-radius: 0 var(--jg-radius-control) var(--jg-radius-control) 0;
  background: var(--jg-color-bg-danger-soft);
  color: var(--jg-color-text-primary);
}
.approval-progress__nodes--diagram > li::after {
  position: absolute;
  inset-inline-start: 100%;
  inset-block-start: 50%;
  width: var(--jg-space-xl);
  transform: translateY(-50%);
  color: var(--jg-color-text-secondary);
  text-align: center;
  content: "→" / "";
}
.approval-progress__nodes--diagram > li:last-child::after,
.approval-progress__nodes--parallel > li::after { content: none; }
.approval-progress__nodes--diagram:not(.approval-progress__nodes--parallel) > li[data-status="处理中"] {
  border-color: var(--jg-color-brand);
  background: var(--jg-color-bg-brand-soft);
}
.approval-progress__nodes--diagram li > p { margin: 0; color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
.approval-progress__node-status {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  padding-inline: var(--jg-space-sm);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-semibold);
  white-space: nowrap;
}
[data-status="处理中"] .approval-progress__node-status { color: var(--jg-color-brand); }
[data-status="已提交"] .approval-progress__node-status,
[data-status="已通过"] .approval-progress__node-status {
  color: color-mix(in srgb, var(--jg-color-success) 65%, var(--jg-color-text-primary));
}
[data-status="已驳回"] .approval-progress__node-status { color: var(--jg-color-danger); }
[data-status="已退回"] .approval-progress__node-status {
  color: color-mix(in srgb, var(--jg-color-warning) 46%, var(--jg-color-text-primary));
}
.approval-progress__parallel-caption,
.approval-progress__serial-caption {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm) var(--jg-space-md);
  padding: var(--jg-space-sm) var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel) var(--jg-radius-panel) 0 0;
  background: var(--jg-color-bg-muted);
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}
.approval-progress__parallel-caption strong,
.approval-progress__serial-current strong { color: var(--jg-color-text-primary); }
.approval-progress__parallel-completion {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums lining-nums;
}
.approval-progress__parallel-completion progress {
  appearance: none;
  inline-size: clamp(3rem, 10cqi, 6rem);
  block-size: var(--jg-space-sm);
  overflow: hidden;
  border: 0;
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-border);
  color: var(--jg-color-brand);
}
.approval-progress__parallel-completion progress::-webkit-progress-bar { background: var(--jg-color-border); }
.approval-progress__parallel-completion progress::-webkit-progress-value { background: var(--jg-color-brand); }
.approval-progress__parallel-completion progress::-moz-progress-bar { background: var(--jg-color-brand); }
.approval-progress__map {
  --approval-connector-color: var(--jg-color-border-strong);
  --approval-rail-indent: var(--jg-space-xs);
  --approval-rail-span: var(--jg-space-md);
  --approval-slot-gap: var(--jg-space-md);
  --approval-connector-offset: var(--jg-space-md);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-block-start: 0;
  border-radius: 0 0 var(--jg-radius-panel) var(--jg-radius-panel);
  background: var(--jg-color-bg-page);
}
.approval-progress__nodes--parallel {
  position: relative;
  grid-auto-flow: row;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-sm);
  overflow: visible;
  margin: 0 0 0 var(--approval-rail-indent);
  padding: var(--jg-space-sm) 0 var(--jg-space-sm) var(--approval-rail-span);
  border-inline-start: var(--jg-border-width-base) solid var(--approval-connector-color);
}
.approval-progress__nodes--parallel > li {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: baseline;
  gap: var(--jg-space-xs) var(--jg-space-sm);
  padding: var(--jg-space-xs) var(--jg-space-md);
}
.approval-progress__nodes--parallel > li::before {
  position: absolute;
  inset-block-start: 50%;
  inset-inline-end: 100%;
  inline-size: var(--approval-rail-span);
  border-block-start: var(--jg-border-width-base) solid var(--approval-connector-color);
  content: "";
}
.approval-progress__nodes--parallel > li > strong { font-size: var(--jg-font-size-subtitle); }
.approval-progress__nodes--parallel .approval-progress__node-status {
  justify-self: end;
  grid-column: 2;
  grid-row: 1;
  padding-inline: var(--jg-space-sm);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-muted);
}
.approval-progress__nodes--parallel .approval-progress__node-people { grid-column: 1; grid-row: 2; margin: 0; }
.approval-progress__nodes--parallel .approval-progress__signed-time {
  grid-column: 2;
  grid-row: 2;
  margin: 0;
  text-align: end;
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums lining-nums;
}
.approval-progress__nodes--parallel > li > small,
.approval-progress__nodes--parallel > li > :deep(.duty-sms-status) {
  grid-column: 1 / -1;
}
.approval-progress__nodes--parallel > li > :deep(.duty-sms-status) {
  margin-top: var(--jg-space-xs);
  padding-top: var(--jg-space-xs);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border-subtle);
  gap: var(--jg-space-xs) var(--jg-space-sm);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.approval-progress__nodes--parallel > li > :deep(.duty-sms-status strong) {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-meta);
}
.approval-progress__nodes--parallel > li > :deep(.duty-sms-status .t-button--variant-text) {
  padding-inline: 0;
  height: auto;
}
.approval-progress__nodes--diagram > li[data-status="已驳回"] {
  border-color: var(--jg-color-danger);
}
.approval-progress__nodes--diagram > li[data-status="已退回"] {
  border-color: var(--jg-color-warning);
}
.approval-progress__nodes--diagram > li[data-status="已跳过"] {
  border-style: dashed;
  border-color: var(--jg-color-border);
  background: var(--jg-color-bg-muted);
}
.approval-progress__rejection-comment {
  grid-column: 1 / -1;
  margin: var(--jg-space-xs) 0 0;
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-danger-soft);
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-compact);
  overflow-wrap: anywhere;
}
.approval-progress__nodes--diagram > li[data-status="已提交"] .approval-progress__node-status,
.approval-progress__nodes--diagram > li[data-status="已通过"] .approval-progress__node-status { background: var(--jg-color-bg-success-soft); }
.approval-progress__nodes--diagram > li[data-status="处理中"] .approval-progress__node-status { background: var(--jg-color-bg-brand-soft); }
.approval-progress__nodes--diagram:not(.approval-progress__nodes--parallel) > li[data-status="处理中"] .approval-progress__node-status { background: var(--jg-color-bg-surface); }
.approval-progress__nodes--diagram > li[data-status="已驳回"] .approval-progress__node-status { background: var(--jg-color-bg-danger-soft); }
.approval-progress__nodes--diagram > li[data-status="已退回"] .approval-progress__node-status { background: var(--jg-color-bg-warning-soft); }
.approval-progress__nodes--diagram > li[data-status="未审批"] .approval-progress__node-status,
.approval-progress__nodes--diagram > li[data-status="未开始"] .approval-progress__node-status,
.approval-progress__nodes--diagram > li[data-status="未执行"] .approval-progress__node-status,
.approval-progress__nodes--diagram > li[data-status="已跳过"] .approval-progress__node-status {
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-tertiary);
}
.approval-progress__nodes--diagram > li[data-stage="post_approval"] {
  border-style: dashed;
}
.approval-progress__nodes--diagram > li[data-stage="post_approval"]:is([data-status="处理中"], [data-status="已通过"], [data-status="已驳回"], [data-status="已退回"]) {
  border-style: solid;
}
.approval-progress__post-summary {
  color: var(--jg-color-text-primary);
  font-weight: var(--jg-font-weight-semibold);
}
.approval-progress__parallel-post {
  position: relative;
  margin-top: var(--jg-space-lg);
  padding-top: var(--jg-space-lg);
  border-top: var(--jg-border-width-base) dashed var(--jg-color-border-strong);
}
.approval-progress__parallel-post::before {
  position: absolute;
  inset-block-start: calc(var(--jg-space-lg) * -1);
  inset-inline-start: var(--approval-rail-indent);
  block-size: var(--jg-space-lg);
  border-inline-start: var(--jg-border-width-base) solid var(--approval-connector-color);
  content: "";
}
@container approval-flow (min-width: 58rem) {
  .approval-progress__map--row .approval-progress__parallel-post::before {
    inset-inline-start: 50%;
  }
}
.approval-progress__nodes--diagram > li:is([data-status="待配置"], [data-status="待其他有权人员"]) .approval-progress__node-status {
  background: var(--jg-color-bg-warning-soft);
  color: color-mix(in srgb, var(--jg-color-warning) 46%, var(--jg-color-text-primary));
}
.approval-progress .approval-progress__parallel-endpoint {
  position: relative;
  margin: 0;
  padding-inline-start: calc(var(--approval-rail-indent) + var(--approval-rail-span));
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.approval-progress__parallel-endpoint::before {
  position: absolute;
  inset-inline-start: 0;
  inline-size: var(--jg-space-sm);
  block-size: var(--jg-space-sm);
  border: var(--jg-border-width-base) solid var(--jg-color-brand);
  border-radius: 50%;
  background: var(--jg-color-bg-panel);
  content: "";
}
.approval-progress__parallel-start::before { inset-block-end: 0; background: var(--jg-color-brand); }
.approval-progress__parallel-result::before { inset-block-start: 0; }
.approval-progress__parallel-result[data-approved]::before { border-color: var(--jg-color-success); background: var(--jg-color-success); }
.approval-progress__parallel-result[data-rejected] { color: var(--jg-color-danger); }
.approval-progress__parallel-result[data-rejected]::before { border-color: var(--jg-color-danger); background: var(--jg-color-danger); }
.approval-progress__parallel-endpoint strong { color: var(--jg-color-text-primary); }
.approval-progress__parallel-start > span { display: block; }
@container approval-flow (min-width: 58rem) {
  .approval-progress__map--row .approval-progress__nodes--parallel {
    grid-auto-flow: column;
    grid-template-columns: none;
    grid-auto-columns: minmax(0, 1fr);
    gap: var(--approval-slot-gap);
    max-inline-size: calc(var(--approval-duty-count) * 13rem);
    margin-inline: auto;
    padding: calc(var(--approval-connector-offset) * 2) 0;
    border-inline-start: 0;
  }
  .approval-progress__map--row .approval-progress__nodes--parallel::before,
  .approval-progress__map--row .approval-progress__nodes--parallel::after {
    position: absolute;
    inset-inline: calc((100% + var(--approval-slot-gap)) / (2 * var(--approval-duty-count)) - var(--approval-slot-gap) / 2);
    border-block-start: var(--jg-border-width-base) solid var(--approval-connector-color);
    content: "";
  }
  .approval-progress__map--row .approval-progress__nodes--parallel::before { inset-block-start: var(--approval-connector-offset); }
  .approval-progress__map--row .approval-progress__nodes--parallel::after { inset-block-end: var(--approval-connector-offset); }
  .approval-progress__map--row .approval-progress__nodes--parallel > li { padding: var(--jg-space-md); align-content: start; }
  .approval-progress__map--row .approval-progress__nodes--parallel > li::before,
  .approval-progress__map--row .approval-progress__nodes--parallel > li::after {
    position: absolute;
    inset-inline: 50% auto;
    inline-size: 0;
    block-size: var(--approval-connector-offset);
    transform: none;
    border: 0;
    border-inline-start: var(--jg-border-width-base) solid var(--approval-connector-color);
    content: "";
  }
  .approval-progress__map--row .approval-progress__nodes--parallel > li::before { inset-block: auto 100%; }
  .approval-progress__map--row .approval-progress__nodes--parallel > li::after { inset-block: 100% auto; }
  .approval-progress__map--row .approval-progress__nodes--parallel > li > strong { grid-column: 1 / -1; }
  .approval-progress__map--row .approval-progress__nodes--parallel .approval-progress__node-people { grid-column: 1 / -1; }
  .approval-progress__map--row .approval-progress__nodes--parallel .approval-progress__node-status {
    justify-self: start;
    grid-column: 1;
    grid-row: 3;
  }
  .approval-progress__map--row .approval-progress__nodes--parallel .approval-progress__signed-time { grid-row: 3; }
  .approval-progress__map--row .approval-progress__parallel-endpoint { padding-inline-start: 0; text-align: center; }
  .approval-progress__map--row .approval-progress__parallel-endpoint::before { display: none; }
  .approval-progress__map--row .approval-progress__parallel-start::after,
  .approval-progress__map--row .approval-progress__parallel-result::after {
    position: absolute;
    inset-inline-start: 50%;
    block-size: var(--approval-connector-offset);
    border-inline-start: var(--jg-border-width-base) solid var(--approval-connector-color);
    content: "";
  }
  .approval-progress__map--row .approval-progress__parallel-start::after { inset-block-start: 100%; }
  .approval-progress__map--row .approval-progress__parallel-result::after { inset-block-end: 100%; }
}
.approval-progress p { margin: var(--jg-space-sm) 0; }
.approval-progress__nodes--parallel .approval-progress__node-people,
.approval-progress__nodes--parallel .approval-progress__signed-time {
  color: var(--jg-color-text-secondary);
}
@container approval-flow (max-width: 44rem) {
  .approval-progress__nodes--diagram:not(.approval-progress__nodes--parallel) {
    grid-auto-flow: row;
    grid-template-columns: minmax(0, 1fr);
  }
  .approval-progress__nodes--diagram:not(.approval-progress__nodes--parallel) > li:not(:last-child)::after {
    inset-inline-start: 50%;
    inset-block-start: 100%;
    height: var(--jg-space-xl);
    transform: translateX(-50%);
    display: grid;
    place-items: center;
    content: "↓" / "";
  }
}
@container jg-page (max-width: 980px) {
  .approval-progress__nodes--diagram:not(.approval-progress__nodes--parallel) {
    grid-auto-flow: row;
    grid-template-columns: minmax(0, 1fr);
  }
  .approval-progress__nodes--diagram:not(.approval-progress__nodes--parallel) > li:not(:last-child)::after {
    inset-inline-start: 50%;
    inset-block-start: 100%;
    height: var(--jg-space-xl);
    transform: translateX(-50%);
    display: grid;
    place-items: center;
    content: "↓" / "";
  }
}
@media (max-width: 767px) {
  .approval-progress {
    padding: var(--jg-space-md);
  }
  .approval-progress__nodes--diagram:not(.approval-progress__nodes--parallel) {
    grid-auto-flow: row;
    grid-template-columns: minmax(0, 1fr);
  }
  .approval-progress__nodes--diagram:not(.approval-progress__nodes--parallel) > li:not(:last-child)::after {
    inset-inline-start: 50%;
    inset-block-start: 100%;
    height: var(--jg-space-xl);
    transform: translateX(-50%);
    display: grid;
    place-items: center;
    content: "↓" / "";
  }
  .approval-progress__nodes--parallel > li {
    grid-template-columns: minmax(0, 1fr);
  }
  .approval-progress__nodes--parallel .approval-progress__node-status,
  .approval-progress__nodes--parallel .approval-progress__signed-time {
    grid-column: 1;
    grid-row: auto;
    justify-self: start;
    text-align: start;
  }
  .approval-progress__nodes--parallel .approval-progress__node-people {
    grid-column: 1;
    grid-row: auto;
  }
}
.approval-progress small { color: var(--jg-color-text-secondary); }
.approval-progress details { margin-top: var(--jg-space-md); }
.approval-progress ul { padding-left: var(--jg-space-lg); }
</style>
