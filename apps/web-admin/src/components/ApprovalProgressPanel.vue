<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";
import { useAuthStore } from "../auth/auth.store";
import DutySmsStatusPanel from "./DutySmsStatusPanel.vue";
import ApprovalDocumentDownload from "./approval/ApprovalDocumentDownload.vue";
import JgActionButton from "./JgActionButton.vue";
import { fetchApprovalProgress, fetchRelatedApprovals, remindApprovalBySms, ApprovalProgressApiError, type ApprovalProgress, type ApprovalPerson } from "../api/approval-progress.api";

const props = defineProps<{
  instanceId?: string;
  businessType?: string;
  businessId?: string;
  refreshKey?: string;
  viewer?: boolean;
  presentation?: "diagram";
}>();
const auth = useAuthStore();
const transitionSmsTypes = new Set([
  "project_expense_request", "project_financing_quota", "project_settlement_exception_quota", "fund_execution_case"
]);
const correctionStatuses = new Set(["rejected", "returned", "returned_to_applicant"]);
const progressView = () => props.viewer ? "viewable" as const : "participant" as const;
const flows = ref<ApprovalProgress[]>([]);
const loading = ref(false);
const sending = ref(false);
const error = ref("");
let generation = 0;
const requests = new Map<string, { requestId: string; reminderToken: string; recipientIds: string[] }>();
const selections = ref<Record<string, { token: string; recipientIds: string[] }>>({});
const names = (people: ApprovalPerson[], fallback = "暂无有效人员") => people.map(p => p.name).join("、") || fallback;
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
const nodePeople = (flow: ApprovalProgress, node: ApprovalProgress["nodes"][number]) => {
  if (node.rejection) return node.rejection.actor.name;
  if (flow.parallelCompletion && node.signatures?.length) return names(node.signatures);
  const list = node.pending.length ? node.pending : node.participants;
  return names(list, isActiveFlow(flow) ? "暂无有效人员" : "未分配审批人");
};
const time = (value: string) => new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
const minuteDateTime = (value: string) => new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short", hour12: false });
const shortTime = (value: string) => new Date(value).toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hour12: false });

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

async function load() {
  const own = ++generation;
  flows.value = [];
  error.value = "";
  loading.value = true;
  try {
    const result: ApprovalProgress[] = [];
    if (props.instanceId) result.push(await fetchApprovalProgress(props.instanceId, progressView()));
    else if (props.businessType && props.businessId) {
      let cursor: string | undefined;
      do {
        const page = await fetchRelatedApprovals({ businessType: props.businessType, businessId: props.businessId, cursor, view: progressView() });
        if (own !== generation) return;
        result.push(...page.items);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
    }
    if (own === generation) {
      for (const flow of result) {
        const request = requests.get(flow.id);
        if (request && flow.reminders.some(reminder => reminder.id === request.requestId)) requests.delete(flow.id);
      }
      flows.value = result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }
  } catch (cause) { if (own === generation) error.value = cause instanceof Error ? cause.message : "审批进度读取失败"; }
  finally { if (own === generation) loading.value = false; }
}

function isOwnPendingDuty(flow: ApprovalProgress, node: ApprovalProgress["nodes"][number]) {
  return !flow.viewerOnly && flow.canHandle && node.pending.some(person => person.id === auth.user?.id);
}

function isOwnCorrection(flow: ApprovalProgress) {
  return !flow.viewerOnly && correctionStatuses.has(flow.status) && flow.applicant.id === auth.user?.id;
}

function eligibleRecipients(flow: ApprovalProgress) {
  return flow.remindableRecipients ?? flow.pendingRecipients;
}

function recipientLabel(flow: ApprovalProgress, user: ApprovalPerson) {
  const duties = [...new Set(
    flow.nodes
      .filter(node => node.pending.some(person => person.id === user.id))
      .map(node => node.name.trim())
      .filter(name => Boolean(name) && name !== user.name.trim())
  )];
  return duties.length ? `${user.name}（${duties.join("、")}）` : user.name;
}

function reminderSummaryRecipient(flow: ApprovalProgress, user: ApprovalPerson) {
  return eligibleRecipients(flow).length > 1 ? recipientLabel(flow, user) : user.name;
}

function selectedRecipients(flow: ApprovalProgress) {
  const eligible = eligibleRecipients(flow);
  const selection = selections.value[flow.id];
  if (selection?.token === flow.reminderToken) {
    return eligible.filter(user => selection.recipientIds.includes(user.id));
  }
  // 只有 1 位待办人时默认选中；多位待办人时默认不勾选，避免一键误群发，由发起人点选具体催办对象。
  return eligible.length === 1 ? eligible : [];
}

function selectRecipients(flow: ApprovalProgress, values: Array<string | number>) {
  selections.value[flow.id] = { token: flow.reminderToken, recipientIds: values.map(String) };
}

class ReminderStateChangedError extends Error {}

async function sendReminderWithCapability(instanceId: string, requestId: string, reminderToken: string, recipientIds: string[]) {
  const capability = await fetchApprovalProgress(instanceId);
  const operationAllowed = capability.canRemind;
  if (!operationAllowed) throw new ReminderStateChangedError("审批状态已变化，请刷新进度");
  // Keep the recipient version confirmed on screen; the POST rejects any intervening change.
  return remindApprovalBySms(instanceId, requestId, reminderToken, recipientIds);
}

async function remind(flow: ApprovalProgress) {
  if (sending.value || flow.viewerOnly || !flow.canRemind) return;
  const recipientIds = selectedRecipients(flow).map(user => user.id);
  if (!recipientIds.length) return;
  const own = generation;
  sending.value = true;
  error.value = "";
  // Retain the key on network failure, so retrying an uncertain response cannot send again.
  const request = requests.get(flow.id) ?? { requestId: crypto.randomUUID(), reminderToken: flow.reminderToken, recipientIds };
  requests.set(flow.id, request);
  try {
    const result = await sendReminderWithCapability(flow.id, request.requestId, request.reminderToken, request.recipientIds);
    if (result.reminders.some(reminder => reminder.id === request.requestId)) requests.delete(flow.id);
    if (own === generation) flows.value = flows.value.map(item => item.id === result.id ? result : item);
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

function remindDisabledReason(flow: ApprovalProgress): string {
  if (sending.value) return "正在发送催办短信，请稍候";
  if (!flow.canRemind) {
    if (flow.reminderUnavailableReason) {
      const remaining = cooldownSeconds(flow.nextRemindAt);
      return remaining > 0
        ? `${flow.reminderUnavailableReason}（约 ${remaining} 秒后可再催办）`
        : flow.reminderUnavailableReason;
    }
    const remaining = cooldownSeconds(flow.nextRemindAt);
    if (remaining > 0) return `催办冷却中，请约 ${remaining} 秒后再试`;
    return "当前审批状态暂不支持短信催办";
  }
  if (!eligibleRecipients(flow).length) {
    return "当前节点暂无可催办的待处理人";
  }
  return "";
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

function syncCooldownTimer() {
  nowMs.value = Date.now();
  const hasActiveCooldown = flows.value.some(flow => !flow.viewerOnly && cooldownSeconds(flow.nextRemindAt) > 0);
  if (!hasActiveCooldown) {
    stopCooldownTimer();
    return;
  }
  if (cooldownTimer === null) {
    cooldownTimer = setInterval(() => {
      nowMs.value = Date.now();
      if (!flows.value.some(flow => !flow.viewerOnly && cooldownSeconds(flow.nextRemindAt) > 0)) {
        stopCooldownTimer();
      }
    }, 1000);
  }
}

watch(flows, () => { syncCooldownTimer(); });
onBeforeUnmount(() => { stopCooldownTimer(); });

watch(() => [props.instanceId, props.businessType, props.businessId, props.refreshKey, props.viewer], () => { void load(); }, { immediate: true });
</script>

<template>
  <section
    class="approval-progress"
    aria-label="完整审批进度"
  >
    <div class="approval-progress__head">
      <h2>完整审批进度</h2>
      <!-- ui-rules-ignore: async-status-poll; 审批并发状态核对与 e2e/approval-progress.e2e.ts 强依赖手动拉取最新进度 -->
      <t-button
        variant="text"
        :loading="loading"
        :disabled="sending"
        @click="load"
      >
        刷新进度
      </t-button>
    </div>
    <t-alert
      v-if="error"
      theme="error"
      :message="error"
    />
    <p v-if="loading">
      正在读取审批进度…
    </p>
    <p v-else-if="!flows.length && !error">
      暂无已提交且与你相关的审批流程。
    </p>
    <article
      v-for="flow in flows"
      :key="flow.id"
      class="approval-progress__flow"
      :class="{ 'approval-progress__flow--parallel': flow.parallelCompletion }"
      :style="flow.parallelCompletion ? { '--approval-duty-count': flow.nodes.length } : undefined"
    >
      <header class="approval-progress__flow-head">
        <h3>{{ flow.title }} · {{ flow.businessCode }}</h3>
        <div class="approval-progress__flow-actions">
          <ApprovalDocumentDownload
            v-if="flow.businessType && flow.businessId"
            :business-type="flow.businessType"
            :business-id="flow.businessId"
            :approval-instance-id="flow.businessType === 'expense_claim' ? flow.id : undefined"
            :refresh-key="`${flow.id}:${flow.status}`"
          />
          <t-popconfirm
            v-if="!flow.viewerOnly"
            placement="bottom-right"
            :confirm-btn="{ content: '立即发送短信', disabled: !selectedRecipients(flow).length || sending }"
            @confirm="remind(flow)"
          >
            <template #content>
              <div class="approval-progress__remind-content">
                <p v-if="selectedRecipients(flow).length">将立即向{{ selectedRecipients(flow).map(user => reminderSummaryRecipient(flow, user)).join('、') }}发送催办短信？</p>
                <p v-else>请勾选需要催办的待处理人（默认不全选，避免打扰他人）</p>
                <p class="approval-progress__remind-hint">确认后将立即向所选未办理人员发送催办短信，同节点 1 分钟内不可重复催办。</p>
                <t-checkbox-group
                  v-if="flow.canRemind && eligibleRecipients(flow).length > 1"
                  :value="selectedRecipients(flow).map(user => user.id)"
                  :options="eligibleRecipients(flow).map(user => ({label: recipientLabel(flow, user), value: user.id}))"
                  :disabled="sending"
                  aria-label="选择催办对象"
                  @change="selectRecipients(flow, $event)"
                />
              </div>
            </template>
            <JgActionButton
              theme="primary"
              variant="outline"
              :disabled="!flow.canRemind || !eligibleRecipients(flow).length || sending"
              :disabled-reason="remindDisabledReason(flow)"
              :loading="sending"
            >
              短信催办
            </JgActionButton>
          </t-popconfirm>
        </div>
        <p v-if="!flow.viewerOnly && flow.reminderUnavailableReason" class="approval-progress__remind-status">
          {{ flow.reminderUnavailableReason }}<span v-if="flow.nextRemindAt">（下次可催办：{{ time(flow.nextRemindAt) }}<template v-if="cooldownSeconds(flow.nextRemindAt) > 0">，约 {{ cooldownSeconds(flow.nextRemindAt) }} 秒后</template>）</span>
        </p>
      </header>
      <p v-if="flow.viewerOnly">
        你当前只有查看权。
      </p>
      <template v-if="flow.parallelCompletion">
        <div class="approval-progress__parallel-caption">
          <strong>并签审批</strong>
          <div class="approval-progress__parallel-completion">
            <progress :value="flow.parallelCompletion.completed" :max="flow.parallelCompletion.total" aria-label="已通过职责数" />
            <span>{{ flow.parallelCompletion.completed }} / {{ flow.parallelCompletion.total }} 已通过</span>
          </div>
        </div>
      </template>
      <template v-else>
        <div class="approval-progress__serial-caption">
          <span class="approval-progress__serial-meta">{{ flow.projectName }} · {{ submissionPeopleLabel(flow) }}发起 · {{ time(flow.createdAt) }}</span>
          <span class="approval-progress__serial-current">
            <strong>当前：{{ flow.currentNodeName }}</strong><template v-if="flow.pendingRecipients.length"> · 等待{{ names(flow.pendingRecipients) }}</template>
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
              {{ submissionPeopleLabel(flow) }} · <time :datetime="flow.createdAt" :title="time(flow.createdAt)">{{ minuteDateTime(flow.createdAt) }}</time>
            </p>
            <span class="approval-progress__node-status">已提交</span>
          </li>
          <li
            v-for="(node, index) in flow.nodes"
            :key="index"
            :data-status="node.status"
            :aria-current="!flow.parallelCompletion && node.status === '处理中' ? 'step' : undefined"
          >
            <strong>{{ node.name }}</strong>
            <p v-if="node.rejection" class="approval-progress__node-people">
              {{ node.rejection.actor.name }}
            </p>
            <p v-else-if="flow.parallelCompletion && node.signatures?.length" class="approval-progress__node-people">
              {{ names(node.signatures) }}
            </p>
            <p v-else class="approval-progress__node-people">
              <template v-if="!flow.parallelCompletion || node.mode === '会签' || node.participants.length > 1">{{ node.mode }} · </template>
              {{ nodePeople(flow, node) }}
            </p>
            <span class="approval-progress__node-status">{{ node.status === '处理中' ? (flow.parallelCompletion ? '待审批' : '当前办理') : node.status }}</span>
            <p v-if="node.rejection && flow.parallelCompletion" class="approval-progress__signed-time">
              <time :datetime="node.rejection.actedAt" :title="time(node.rejection.actedAt)">{{ shortTime(node.rejection.actedAt) }}</time>
            </p>
            <p v-else-if="node.signatures?.length && flow.parallelCompletion" class="approval-progress__signed-time">
              <template v-for="(signature, signatureIndex) in node.signatures" :key="signature.id">
                <span v-if="signatureIndex" aria-hidden="true">、</span><time :datetime="signature.signedAt" :title="time(signature.signedAt)">{{ shortTime(signature.signedAt) }}</time>
              </template>
            </p>
            <p v-else-if="node.rejection" class="approval-progress__node-detail">
              已驳回：{{ node.rejection.actor.name }}（{{ time(node.rejection.actedAt) }}）
            </p>
            <p v-else-if="node.signatures?.length" class="approval-progress__node-detail">
              已签字：{{ node.signatures.map(signature => `${signature.name}（${time(signature.signedAt)}）`).join('、') }}
            </p>
            <p v-if="node.rejection?.comment" class="approval-progress__rejection-comment">
              驳回意见：{{ node.rejection.comment }}
            </p>
            <small v-if="node.legacyRoster">此历史节点未保存人员名单，以上为当前岗位人员；实际处理人以处理记录为准。</small>
            <DutySmsStatusPanel
              v-if="flow.businessType === 'expense_claim' && isOwnPendingDuty(flow, node)"
              domain="expense-claim-approvals"
              :business-id="flow.businessId"
              :expected-approval-instance-id="flow.id"
              :duty-key="String(index)"
              :label="`${node.name}待办短信`"
              only-on-error
            />
            <DutySmsStatusPanel
              v-if="transitionSmsTypes.has(flow.businessType) && index === flow.currentNodeIndex && isOwnPendingDuty(flow, node)"
              domain="approval-progress"
              :business-id="flow.id"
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
      </div>
      <DutySmsStatusPanel
        v-if="flow.businessType === 'expense_claim' && isOwnCorrection(flow)"
        domain="expense-claim-approvals"
        :business-id="flow.businessId"
        :expected-approval-instance-id="flow.id"
        label="退回修改短信"
        only-on-error
      />
      <DutySmsStatusPanel
        v-if="transitionSmsTypes.has(flow.businessType) && isOwnCorrection(flow)"
        domain="approval-progress"
        :business-id="flow.id"
        label="退回修改短信"
        only-on-error
      />
      <details
        v-if="flow.history.length"
        open
      >
        <summary>处理记录</summary>
        <ul>
          <li
            v-for="entry in flow.history"
            :key="entry.id"
          >
            {{ time(entry.createdAt) }} · {{ entry.actor.name }} · {{ entry.action }}<span v-if="entry.comment">：{{ entry.comment }}</span>
          </li>
        </ul>
      </details>
      <details
        v-if="flow.reminders.length"
        open
      >
        <summary>短信催办记录</summary>
        <ul>
          <li
            v-for="entry in flow.reminders"
            :key="entry.id"
          >
            {{ time(entry.createdAt) }} · {{ entry.actor.name }}催办{{ names(entry.recipients) }}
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
  </section>
</template>

<style scoped>
.approval-progress { display: grid; gap: 16px; min-width: 0; padding: 20px 24px; background: var(--jg-color-bg-panel); border: var(--jg-border-width-base) solid var(--jg-color-border); border-radius: var(--jg-radius-panel); overflow-wrap: anywhere; }
.approval-progress__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--jg-space-sm); padding-bottom: 12px; border-bottom: var(--jg-border-width-base) solid var(--jg-color-border); }
.approval-progress__head h2 { margin: 0; font-size: 15px; font-weight: 600; color: var(--jg-color-text-primary); }
.approval-progress__flow { container: approval-flow / inline-size; min-width: 0; padding-top: 12px; border-top: var(--jg-border-width-base) solid var(--jg-color-border); }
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
  line-height: 1.45;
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
  gap: var(--jg-space-xs);
}
.approval-progress__nodes--diagram:not(.approval-progress__nodes--parallel) > li > strong {
  font-size: var(--jg-font-size-subtitle);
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
  align-items: center;
  gap: var(--jg-space-sm);
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-variant-numeric: tabular-nums;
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
  font-variant-numeric: tabular-nums;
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
.approval-progress__rejection-comment {
  grid-column: 1 / -1;
  margin: var(--jg-space-xs) 0 0;
  padding: var(--jg-space-xs) var(--jg-space-sm);
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-danger-soft);
  color: var(--jg-color-danger);
  font-size: var(--jg-font-size-meta);
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.approval-progress__nodes--diagram > li[data-status="已提交"] .approval-progress__node-status,
.approval-progress__nodes--diagram > li[data-status="已通过"] .approval-progress__node-status { background: var(--jg-color-bg-success-soft); }
.approval-progress__nodes--diagram > li[data-status="处理中"] .approval-progress__node-status { background: var(--jg-color-bg-brand-soft); }
.approval-progress__nodes--diagram:not(.approval-progress__nodes--parallel) > li[data-status="处理中"] .approval-progress__node-status { background: var(--jg-color-bg-surface); }
.approval-progress__nodes--diagram > li[data-status="已驳回"] .approval-progress__node-status { background: var(--jg-color-bg-danger-soft); }
.approval-progress__nodes--diagram > li[data-status="未审批"] .approval-progress__node-status {
  background: var(--jg-color-bg-muted);
  color: var(--jg-color-text-tertiary);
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
.approval-progress small { color: var(--jg-color-text-secondary); }
.approval-progress details { margin-top: var(--jg-space-md); }
.approval-progress ul { padding-left: var(--jg-space-lg); }
</style>
