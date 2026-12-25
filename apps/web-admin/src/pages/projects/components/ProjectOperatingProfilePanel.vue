<template>
  <t-space
    direction="vertical"
    size="large"
    class="profile-panel"
  >
    <t-card :loading="loading">
      <template #title>
        <span>项目经营档案</span>
        <JgBusinessHelp
          title="双日期独立维护说明"
          text="经营账生效日表示正式业务优先进入系统的起点；接管完成日表示历史数据接管完成，两者不会互相推导。"
        />
      </template>
      <t-form
        v-if="profile?.canManage"
        label-align="top"
        @submit="saveProfile"
      >
        <BusinessEntryForm
          v-if="profileDefinition?.key === 'project_operating_profile'"
          v-model="profileDraft"
          :definition="profileDefinition"
          :errors="profileErrors"
          :readonly="saving"
        />
        <t-button
          v-if="profile.canManage"
          type="submit"
          :loading="saving"
          :disabled="profileDefinition?.key !== 'project_operating_profile'"
        >
          保存经营档案
        </t-button>
      </t-form>
      <div
        v-else-if="profile"
        class="profile-readonly"
      >
        <t-descriptions
          :column="isCompact ? 1 : 2"
          bordered
        >
          <t-descriptions-item label="经营账生效日">
            {{ profile.operatingLedgerEffectiveDate || "未启用（待财务主管开启）" }}
          </t-descriptions-item>
          <t-descriptions-item label="接管完成日">
            {{ profile.takeoverCompletedDate || "未完成" }}
          </t-descriptions-item>
          <t-descriptions-item label="经营接管状态">
            {{ PROJECT_OPERATING_TAKEOVER_STATUS_LABELS[profile.takeoverStatus] || formatLedgerStatusToken(profile.takeoverStatus, "接管状态待核对") }}
          </t-descriptions-item>
          <t-descriptions-item label="承包模式">
            {{ PROJECT_CONTRACTING_MODE_LABELS[effectiveContractingMode] }}
          </t-descriptions-item>
        </t-descriptions>
        <t-alert
          theme="info"
          message="当前账号仅具备只读查看权限。如需开启项目经营账或维护经营接管日期，请联系本项目已入组的财务主管办理。"
        />
      </div>
      <t-alert
        v-else-if="!loading"
        theme="info"
        message="暂无可展示的项目经营档案信息，请稍后重试或联系项目管理员。"
      />
    </t-card>
    <t-card>
      <template #title>
        <span>总包主体与承包模式</span>
        <JgBusinessHelp
          title="项目主体关系说明"
          :text="`${subjectRelationshipMessage} 每个项目绑定一家施工企业，首次绑定后固定；若锁定为我方公司自营总包，则无需绑定外部施工企业。`"
        />
      </template>
      <template v-if="effectiveContractingMode === 'external_construction_enterprise' && profile?.constructionEnterprise">
        <t-descriptions
          :column="isCompact ? 1 : 2"
          bordered
        >
          <t-descriptions-item label="施工企业">
            {{ profile.constructionEnterprise.name }}
          </t-descriptions-item>
          <t-descriptions-item label="统一社会信用代码">
            {{ profile.constructionEnterprise.creditCode || "未登记" }}
          </t-descriptions-item>
          <t-descriptions-item label="生效日">
            <t-space
              size="small"
              align="center"
            >
              <span>{{ formatBeijingDate(profile.constructionEnterprise.effectiveFrom) }}</span>
              <t-link
                v-if="profile?.canManageMasterData"
                theme="primary"
                @click="openAdjustEffectiveDateDialog"
              >
                提前生效日
              </t-link>
            </t-space>
          </t-descriptions-item>
          <t-descriptions-item label="锁定状态">
            绑定后固定，不提供更换（仅支持向前调早生效日）
          </t-descriptions-item>
        </t-descriptions>
      </template>
      <template v-else-if="effectiveContractingMode === 'self_operated' && profile?.generalContractorCompany">
        <t-descriptions
          :column="isCompact ? 1 : 2"
          bordered
        >
          <t-descriptions-item label="承包模式">
            我方公司自营总包
          </t-descriptions-item>
          <t-descriptions-item label="我方总包公司">
            {{ profile.generalContractorCompany.name }}
          </t-descriptions-item>
          <t-descriptions-item label="统一社会信用代码">
            {{ profile.generalContractorCompany.creditCode || "未登记" }}
          </t-descriptions-item>
          <t-descriptions-item label="生效日">
            {{ formatBeijingDate(profile.generalContractorCompany.effectiveFrom) }}
          </t-descriptions-item>
          <t-descriptions-item label="锁定状态">
            绑定后固定，不可更换或切换模式
          </t-descriptions-item>
        </t-descriptions>
      </template>
      <template v-else-if="profile?.canManageMasterData">
        <t-radio-group
          v-if="effectiveContractingMode === 'unconfigured'"
          v-model="selectedContractingMode"
          variant="default-filled"
          class="mode-switch"
        >
          <t-radio-button value="external_construction_enterprise">
            外部施工企业总包
          </t-radio-button>
          <t-radio-button value="self_operated">
            我方公司自营总包（无挂靠）
          </t-radio-button>
        </t-radio-group>
        <template v-if="effectiveContractingMode !== 'unconfigured' || selectedContractingMode === 'external_construction_enterprise'">
          <t-alert
            theme="info"
            message="每个项目绑定一家施工企业，首次绑定后固定。由董事长或公司级综合部主管核对企业及真实生效日后维护；未绑定项目不能办理正式经营业务。"
          />
          <t-form
            label-align="top"
            class="construction-form"
            @submit="saveConstructionEnterprise"
          >
            <BusinessEntryForm
              v-if="constructionDefinition?.key === 'project_construction_enterprise'"
              v-model="constructionDraft"
              :definition="constructionDefinition"
              :errors="constructionErrors"
              :readonly="savingConstruction"
              :options-by-field="{ businessPartyVersionId: constructionOptions }"
            />
            <t-button
              type="submit"
              :loading="savingConstruction"
              :disabled="constructionDefinition?.key !== 'project_construction_enterprise'"
            >
              绑定唯一施工企业
            </t-button>
          </t-form>
        </template>
        <template v-else>
          <t-alert
            theme="info"
            message="绑定我方公司作为本项目总包后永久锁定，不可切换为外部施工企业；系统将自动把该公司加入「我方参与公司」并按条件启用项目经营账。"
          />
          <t-form
            label-align="top"
            class="construction-form"
            @submit="saveSelfOperatedGeneralContractor"
          >
            <BusinessEntryForm
              v-if="selfOperatedDefinition?.key === 'project_self_operated_general_contractor'"
              v-model="selfOperatedDraft"
              :definition="selfOperatedDefinition"
              :errors="selfOperatedErrors"
              :readonly="savingSelfOperated"
              :options-by-field="{ companyEntityId: companyOptions }"
            />
            <t-button
              type="submit"
              :loading="savingSelfOperated"
              :disabled="selfOperatedDefinition?.key !== 'project_self_operated_general_contractor'"
            >
              绑定我方自营总包公司
            </t-button>
          </t-form>
        </template>
      </template>
      <t-alert
        v-else
        theme="info"
        message="每个项目需先配置总包主体（外部施工企业总包或我方公司自营总包），首次绑定后固定；未配置前不能办理正式经营业务。"
      />
    </t-card>
    <t-card title="我方参与公司">
      <div class="jg-table-region jg-table-region--standard">
        <t-table
          row-key="id"
          :data="profile?.participatingCompanies ?? []"
          :columns="columns"
          size="small"
        >
        <template #companyName="{ row }">
          <t-space
            size="small"
            align="center"
          >
            <span>{{ row.companyName }}</span>
            <t-tag
              v-if="isGeneralContractorParticipant(row)"
              theme="primary"
              variant="light"
            >
              本项目总包
            </t-tag>
          </t-space>
        </template>
        <template #status="{ row }">
          <t-tag
            variant="light"
            :theme="row.status === 'active' ? 'success' : 'default'"
          >
            {{ row.status === "scheduled_active" ? "待生效" : row.status === "active" ? "参与中" : row.status === "scheduled_inactive" ? "已安排停止" : "已停止新增业务" }}
          </t-tag>
        </template>
        <template #operation="{ row }">
          <span
            v-if="isGeneralContractorParticipant(row)"
            class="protected-participant-note"
          >
            总包主体，不可停止或移出
          </span>
          <t-space v-else-if="profile?.canManageMasterData && (row.status === 'scheduled_active' || row.status === 'active')">
            <t-link
              v-if="row.status === 'active'"
              theme="warning"
              @click="deactivate(row.id)"
            >
              停止新增
            </t-link>
            <t-popconfirm
              content="仅无正式事实时可以删除，确认删除？"
              @confirm="remove(row.id)"
            >
              <t-link theme="danger">
                删除
              </t-link>
            </t-popconfirm>
          </t-space>
        </template>
        </t-table>
      </div>
      <t-form
        v-if="profile?.canManageMasterData"
        label-align="top"
        class="construction-form"
        @submit="addParticipant"
      >
        <BusinessEntryForm
          v-if="participantDefinition?.key === 'project_participating_company_add'"
          v-model="participantDraft"
          :definition="participantDefinition"
          :errors="participantErrors"
          :readonly="adding"
          :options-by-field="{ companyEntityId: companyOptions }"
        />
        <t-button
          type="submit"
          :loading="adding"
          :disabled="participantDefinition?.key !== 'project_participating_company_add'"
        >
          新增参与公司
        </t-button>
      </t-form>
    </t-card>
    <t-alert
      v-if="message"
      :theme="tone"
      :message="message"
    />
    <t-dialog
      attach="body"
      v-if="profile?.canManageMasterData && effectiveContractingMode === 'external_construction_enterprise' && profile?.constructionEnterprise"
      v-model:visible="adjustEffectiveDateVisible"
      header="提前施工企业生效日"
      :confirm-btn="{ content: '确认提前', loading: adjustEffectiveDateSaving, disabled: adjustEffectiveDateSaving }"
      @confirm="confirmAdjustEffectiveDate"
    >
      <t-space
        direction="vertical"
        size="medium"
        class="adjust-effective-date-body"
      >
        <t-alert
          theme="info"
          message="仅支持将当前施工企业生效日向前调早（不更换企业），用于补录更早日期的历史业主结算、业主付款或表外业务；调整后不可再向后推迟。"
        />
        <t-form label-align="top">
          <t-form-item label="当前施工企业">
            <span>{{ profile.constructionEnterprise.name }}（当前生效日：{{ formatBeijingDate(profile.constructionEnterprise.effectiveFrom) }}）</span>
          </t-form-item>
          <t-form-item
            label="新的生效日"
            required
          >
            <t-date-picker
              v-model="adjustEffectiveDateForm.effectiveFrom"
              value-type="YYYY-MM-DD"
              :disable-date="disableAdjustEffectiveDate"
              placeholder="请选择早于当前生效日的日期"
              :disabled="adjustEffectiveDateSaving"
            />
          </t-form-item>
          <t-form-item
            label="调整原因"
            required
          >
            <t-textarea
              v-model="adjustEffectiveDateForm.changeReason"
              :maxlength="500"
              placeholder="例如：补录历史业主付款，将施工企业生效日调整至实际开工日"
              :disabled="adjustEffectiveDateSaving"
            />
          </t-form-item>
        </t-form>
        <t-alert
          v-if="adjustEffectiveDateError"
          theme="error"
          :message="adjustEffectiveDateError"
          role="alert"
        />
      </t-space>
    </t-dialog>
    <t-dialog
      attach="body"
      v-if="profile?.canManageMasterData"
      v-model:visible="deactivationVisible"
      header="停止参与公司新增业务"
      :confirm-btn="{ content: '确认停止', loading: deactivationSaving, disabled: !profile.deactivationDefinition || deactivationSaving }"
      @confirm="confirmDeactivate"
    >
      <BusinessEntryForm
        v-if="profile.deactivationDefinition"
        v-model="deactivationDraft"
        :definition="profile.deactivationDefinition"
        :errors="deactivationErrors"
        :readonly="deactivationSaving"
      />
      <t-alert
        v-if="deactivationError"
        theme="error"
        :message="deactivationError"
        role="alert"
      />
    </t-dialog>
  </t-space>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from "vue";
import {
  PROJECT_CONTRACTING_MODE_LABELS,
  PROJECT_OPERATING_TAKEOVER_STATUS_LABELS,
  PROJECT_OPERATING_TAKEOVER_STATUSES,
  type BusinessEntryDraftPayload,
  type BusinessEntrySceneDefinition
} from "@jiangkong/shared-domain";
import BusinessEntryForm from "../../../components/BusinessEntryForm.vue";
import JgBusinessHelp from "../../../components/JgBusinessHelp.vue";
import { useMobileViewport } from "../../../composables/useCompactViewport";
import { fetchBusinessEntryDefinition, validateBusinessEntryDraft } from "../../../api/business-entry.api";
import { formatUnknownApiError } from "../../../api/error-message";
import { formatBeijingDate } from "../../../lib/date-display";
import { formatLedgerStatusToken } from "../../../lib/ledger-plain-text";
import {
  addProjectParticipatingCompany,
  adjustProjectConstructionEnterpriseEffectiveDate,
  assignProjectConstructionEnterprise,
  assignProjectSelfOperatedGeneralContractor,
  deactivateProjectParticipatingCompany,
  validateProjectParticipatingCompanyDeactivation,
  fetchProjectConstructionEnterpriseOptions,
  fetchProjectOperatingProfile,
  fetchProjectParticipatingCompanyOptions,
  removeProjectParticipatingCompany,
  resolveProjectContractingMode,
  updateProjectOperatingProfile,
  type ProjectOperatingProfileReadModel,
  type ProjectParticipatingCompanyReadModel
} from "../../../api/project-operating-profile.api";

const props = defineProps<{ projectId: string }>();
const isCompact = useMobileViewport();
const profile = ref<ProjectOperatingProfileReadModel | null>(null);
const loading = ref(false); const saving = ref(false); const adding = ref(false); const savingConstruction = ref(false); const savingSelfOperated = ref(false);
const message = ref(""); const tone = ref<"success" | "error">("success");
const selectedContractingMode = ref<"external_construction_enterprise" | "self_operated">("external_construction_enterprise");
const deactivationVisible = ref(false); const deactivationSaving = ref(false); const deactivationParticipantId = ref(""); const deactivationError = ref("");
const deactivationDraft = ref<BusinessEntryDraftPayload>({ sceneKey: "project_participating_company_deactivate", values: {} });
const deactivationErrors = ref<Array<{ fieldKey?: string; message: string }>>([]);
const adjustEffectiveDateVisible = ref(false);
const adjustEffectiveDateSaving = ref(false);
const adjustEffectiveDateError = ref("");
const adjustEffectiveDateForm = ref({ effectiveFrom: "", changeReason: "" });
const profileDefinition = shallowRef<BusinessEntrySceneDefinition | null>(null);
const profileErrors = ref<Array<{ fieldKey?: string; message: string }>>([]);
const profileDraft = ref<BusinessEntryDraftPayload>({ sceneKey: "project_operating_profile", values: {} });
const constructionDefinition = shallowRef<BusinessEntrySceneDefinition | null>(null);
const constructionErrors = ref<Array<{ fieldKey?: string; message: string }>>([]);
const constructionDraft = ref<BusinessEntryDraftPayload>({ sceneKey: "project_construction_enterprise", values: {} });
const selfOperatedDefinition = shallowRef<BusinessEntrySceneDefinition | null>(null);
const selfOperatedErrors = ref<Array<{ fieldKey?: string; message: string }>>([]);
const selfOperatedDraft = ref<BusinessEntryDraftPayload>({ sceneKey: "project_self_operated_general_contractor", values: {} });
const participantDefinition = shallowRef<BusinessEntrySceneDefinition | null>(null);
const participantErrors = ref<Array<{ fieldKey?: string; message: string }>>([]);
const participantDraft = ref<BusinessEntryDraftPayload>({ sceneKey: "project_participating_company_add", values: {} });
let loadRequestId = 0;
let projectGeneration = 0;
const companyOptions = ref<Array<{ label: string; value: string }>>([]);
const constructionOptions = ref<Array<{ label: string; value: string }>>([]);
const columns = [{ colKey: "companyName", title: "公司" }, { colKey: "effectiveFrom", title: "生效日" }, { colKey: "endedAt", title: "停止日" }, { colKey: "status", title: "状态" }, { colKey: "operation", title: "操作" }];
const effectiveContractingMode = computed(() => resolveProjectContractingMode(profile.value));
const subjectRelationshipMessage = computed(() => {
  if (effectiveContractingMode.value === "self_operated") {
    return "本项目由我方公司直接担任总包，不存在外部施工企业。业主合同与业主收款均直接归属我方总包公司，下游分包与采购统一按表内合同管理，支持多家我方公司共同参与。";
  }
  const baseMessage = "表内合同：我方公司与下游；表外合同：施工企业与下游；对上合同：我方公司与施工企业。项目经营表内指我方公司、表外指施工企业；业主与施工企业的关系单独核对。";
  if (effectiveContractingMode.value === "unconfigured") {
    return `${baseMessage}如本项目由我方公司直接总包、不存在外部施工企业，请在下方的承包模式中选择「我方公司自营总包」。`;
  }
  return baseMessage;
});

function isGeneralContractorParticipant(row: ProjectParticipatingCompanyReadModel) {
  return (
    effectiveContractingMode.value === "self_operated" &&
    Boolean(profile.value?.generalContractorCompany?.companyEntityId) &&
    row.companyEntityId === profile.value?.generalContractorCompany?.companyEntityId
  );
}

function ownsLoad(requestId: number, expectedProjectId: string) { return requestId === loadRequestId && props.projectId === expectedProjectId; }
function ownsProject(expectedProjectId: string, expectedGeneration: number) { return props.projectId === expectedProjectId && projectGeneration === expectedGeneration; }
function resetProjectForms() { profile.value = null; selectedContractingMode.value = "external_construction_enterprise"; profileDefinition.value = null; profileErrors.value = []; profileDraft.value = { sceneKey: "project_operating_profile", values: {} }; constructionDefinition.value = null; constructionErrors.value = []; constructionDraft.value = { sceneKey: "project_construction_enterprise", values: {} }; selfOperatedDefinition.value = null; selfOperatedErrors.value = []; selfOperatedDraft.value = { sceneKey: "project_self_operated_general_contractor", values: {} }; participantDefinition.value = null; participantErrors.value = []; participantDraft.value = { sceneKey: "project_participating_company_add", values: {} }; companyOptions.value = []; constructionOptions.value = []; message.value = ""; deactivationDraft.value = { sceneKey: "project_participating_company_deactivate", values: {} }; deactivationErrors.value = []; deactivationParticipantId.value = ""; deactivationVisible.value = false; adjustEffectiveDateVisible.value = false; adjustEffectiveDateSaving.value = false; adjustEffectiveDateError.value = ""; adjustEffectiveDateForm.value = { effectiveFrom: "", changeReason: "" }; saving.value = false; adding.value = false; savingConstruction.value = false; savingSelfOperated.value = false; deactivationSaving.value = false; }
async function loadProfileDefinition(projectId: string) {
  const definition = await fetchBusinessEntryDefinition("project_operating_profile", { scope: "project", projectId }, { entityType: "project", entityId: projectId }, "edit");
  if (definition.key !== "project_operating_profile") throw new Error("项目经营档案字段暂不可用，请刷新后重试");
  return definition;
}
async function loadConstructionDefinition(projectId: string) {
  const definition = await fetchBusinessEntryDefinition("project_construction_enterprise", { scope: "project", projectId }, { entityType: "project", entityId: projectId }, "edit");
  if (definition.key !== "project_construction_enterprise") throw new Error("施工企业填写规则暂不可用，请刷新后重试");
  return definition;
}
async function loadSelfOperatedDefinition(projectId: string): Promise<BusinessEntrySceneDefinition | null> {
  try {
    const definition = await fetchBusinessEntryDefinition("project_self_operated_general_contractor", { scope: "project", projectId }, { entityType: "project", entityId: projectId }, "edit");
    return definition.key === "project_self_operated_general_contractor" ? definition : null;
  } catch {
    return null;
  }
}
async function loadParticipantDefinition(projectId: string) {
  const definition = await fetchBusinessEntryDefinition("project_participating_company_add", { scope: "project", projectId }, { entityType: "project", entityId: projectId }, "edit");
  if (definition.key !== "project_participating_company_add") throw new Error("参与公司填写规则暂不可用，请刷新后重试");
  return definition;
}
async function load() {
  const expectedProjectId = props.projectId;
  const requestId = ++loadRequestId;
  loading.value = true;
  try {
    const value = await fetchProjectOperatingProfile(expectedProjectId);
    if (!ownsLoad(requestId, expectedProjectId)) return;
    profile.value = value;
    profileDefinition.value = null;
    profileErrors.value = [];
    profileDraft.value = { sceneKey: "project_operating_profile", target: { entityType: "project", entityId: expectedProjectId }, values: { operatingLedgerEffectiveDate: value.operatingLedgerEffectiveDate, takeoverCompletedDate: value.takeoverCompletedDate, takeoverStatus: value.takeoverStatus } };
    if (value.canManage) {
      const definition = await loadProfileDefinition(expectedProjectId);
      if (!ownsLoad(requestId, expectedProjectId)) return;
      profileDefinition.value = definition;
      profileDraft.value.definitionVersion = definition.version;
    }
    if (value.canManageMasterData) {
      const [companies, enterprises, enterpriseDefinition, companyDefinition, selfOperatedDef] = await Promise.all([
        fetchProjectParticipatingCompanyOptions(expectedProjectId),
        fetchProjectConstructionEnterpriseOptions(expectedProjectId),
        loadConstructionDefinition(expectedProjectId),
        loadParticipantDefinition(expectedProjectId),
        loadSelfOperatedDefinition(expectedProjectId)
      ]);
      if (!ownsLoad(requestId, expectedProjectId)) return;
      constructionDefinition.value = enterpriseDefinition;
      participantDefinition.value = companyDefinition;
      selfOperatedDefinition.value = selfOperatedDef;
      companyOptions.value = companies.map(company => ({ label: company.name, value: company.id }));
      constructionOptions.value = enterprises.map(enterprise => ({ label: `${enterprise.name}${enterprise.creditCode ? ` · ${enterprise.creditCode}` : ""} · 第 ${enterprise.versionNo} 版`, value: enterprise.id }));
    } else { companyOptions.value = []; constructionOptions.value = []; selfOperatedDefinition.value = null; }
  } catch (error) { if (ownsLoad(requestId, expectedProjectId)) fail(error); }
  finally { if (ownsLoad(requestId, expectedProjectId)) loading.value = false; }
}
function fail(error: unknown) { tone.value = "error"; message.value = formatUnknownApiError(error, "项目经营档案操作失败，请稍后重试"); }
function ok(text: string) { tone.value = "success"; message.value = text; }
async function saveProfile() {
  if (saving.value || !profile.value?.canManage || profileDefinition.value?.key !== "project_operating_profile") return;
  const projectId = props.projectId;
  const expectedGeneration = projectGeneration;
  const values = { ...profileDraft.value.values };
  saving.value = true;
  profileErrors.value = [];
  message.value = "";
  try {
    const current = await fetchProjectOperatingProfile(projectId);
    if (!ownsProject(projectId, expectedGeneration)) return;
    const operationAllowed = current.canManage;
    if (!operationAllowed) throw new Error("当前用户不能维护项目经营档案");
    profile.value = current;
    const definition = await fetchBusinessEntryDefinition("project_operating_profile", { scope: "project", projectId }, { entityType: "project", entityId: projectId }, "edit");
    if (!ownsProject(projectId, expectedGeneration)) return;
    if (definition.key !== "project_operating_profile") throw new Error("项目经营档案字段暂不可用，请刷新后重试");
    profileDefinition.value = definition;
    const validation = await validateBusinessEntryDraft({ scope: "project", projectId }, {
      sceneKey: definition.key, definitionVersion: definition.version,
      target: { entityType: "project", entityId: projectId }, values
    }, "edit");
    if (!ownsProject(projectId, expectedGeneration)) return;
    profileErrors.value = validation.errors;
    if (!validation.valid) return;
    const takeoverStatus = PROJECT_OPERATING_TAKEOVER_STATUSES.find(value => value === validation.values.takeoverStatus);
    if (!takeoverStatus) throw new Error("经营接管状态不受支持，请重新选择");
    const dateValue = (value: unknown) => typeof value === "string" && value !== "" ? value : null;
    const payload = { operatingLedgerEffectiveDate: dateValue(validation.values.operatingLedgerEffectiveDate), takeoverCompletedDate: dateValue(validation.values.takeoverCompletedDate), takeoverStatus };
    await updateProjectOperatingProfile(projectId, payload);
    if (!ownsProject(projectId, expectedGeneration)) return;
    await load(); if (ownsProject(projectId, expectedGeneration)) ok("项目经营档案已保存");
  } catch (error) { if (ownsProject(projectId, expectedGeneration)) fail(error); }
  finally { if (ownsProject(projectId, expectedGeneration)) saving.value = false; }
}
async function addParticipant() {
  if (adding.value || !profile.value?.canManageMasterData || !participantDefinition.value) return;
  const projectId = props.projectId;
  const expectedGeneration = projectGeneration;
  const values = { ...participantDraft.value.values };
  adding.value = true;
  participantErrors.value = [];
  message.value = "";
  try {
    const current = await fetchProjectOperatingProfile(projectId);
    if (!ownsProject(projectId, expectedGeneration)) return;
    const operationAllowed = current.canManageMasterData;
    if (!operationAllowed) throw new Error("当前用户不能维护项目参与公司");
    profile.value = current;
    const definition = await fetchBusinessEntryDefinition("project_participating_company_add", { scope: "project", projectId }, { entityType: "project", entityId: projectId }, "edit");
    if (!ownsProject(projectId, expectedGeneration)) return;
    if (definition.key !== "project_participating_company_add") throw new Error("参与公司填写规则暂不可用，请刷新后重试");
    participantDefinition.value = definition;
    const validation = await validateBusinessEntryDraft({ scope: "project", projectId }, {
      sceneKey: definition.key, definitionVersion: definition.version,
      target: { entityType: "project", entityId: projectId }, values
    }, "edit");
    if (!ownsProject(projectId, expectedGeneration)) return;
    participantErrors.value = validation.errors;
    if (!validation.valid) return;
    const { companyEntityId, effectiveFrom, changeReason } = validation.values;
    if (typeof companyEntityId !== "string" || typeof effectiveFrom !== "string" || typeof changeReason !== "string") throw new Error("请检查参与公司填写内容");
    await addProjectParticipatingCompany(projectId, { companyEntityId, effectiveFrom, changeReason });
    if (!ownsProject(projectId, expectedGeneration)) return;
    await load();
    if (!ownsProject(projectId, expectedGeneration)) return;
    participantDraft.value = { sceneKey: "project_participating_company_add", values: {} };
    ok("参与公司已加入");
  } catch (error) { if (ownsProject(projectId, expectedGeneration)) fail(error); }
  finally { if (ownsProject(projectId, expectedGeneration)) adding.value = false; }
}
function openAdjustEffectiveDateDialog() {
  adjustEffectiveDateForm.value = { effectiveFrom: "", changeReason: "" };
  adjustEffectiveDateError.value = "";
  adjustEffectiveDateVisible.value = true;
}
function disableAdjustEffectiveDate(value: string) {
  const current = profile.value?.constructionEnterprise?.effectiveFrom;
  if (!current || typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return value >= current.slice(0, 10);
}
async function confirmAdjustEffectiveDate() {
  if (adjustEffectiveDateSaving.value) return;
  const projectId = props.projectId;
  const expectedGeneration = projectGeneration;
  const currentEffectiveDate = profile.value?.constructionEnterprise?.effectiveFrom?.slice(0, 10) ?? "";
  const effectiveFrom = adjustEffectiveDateForm.value.effectiveFrom.trim();
  const changeReason = adjustEffectiveDateForm.value.changeReason.trim();
  adjustEffectiveDateError.value = "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom)) {
    adjustEffectiveDateError.value = "请选择新的施工企业生效日";
    return;
  }
  if (currentEffectiveDate && effectiveFrom >= currentEffectiveDate) {
    adjustEffectiveDateError.value = `新的施工企业生效日必须早于当前生效日（${currentEffectiveDate}）`;
    return;
  }
  if (!changeReason) {
    adjustEffectiveDateError.value = "请填写施工企业生效日调整原因";
    return;
  }
  adjustEffectiveDateSaving.value = true;
  message.value = "";
  try {
    const current = await fetchProjectOperatingProfile(projectId);
    if (!ownsProject(projectId, expectedGeneration)) return;
    const operationAllowed =
      current.canManageMasterData &&
      resolveProjectContractingMode(current) === "external_construction_enterprise" &&
      Boolean(current.constructionEnterprise);
    if (!operationAllowed) throw new Error("当前用户不能调整施工企业生效日");
    profile.value = current;
    await adjustProjectConstructionEnterpriseEffectiveDate(projectId, { effectiveFrom, changeReason });
    if (!ownsProject(projectId, expectedGeneration)) return;
    adjustEffectiveDateVisible.value = false;
    adjustEffectiveDateError.value = "";
    await load();
    if (ownsProject(projectId, expectedGeneration)) ok("施工企业生效日已向前调整");
  } catch (error) {
    if (ownsProject(projectId, expectedGeneration)) {
      adjustEffectiveDateError.value = formatUnknownApiError(error, "调整施工企业生效日失败");
    }
  } finally {
    if (ownsProject(projectId, expectedGeneration)) adjustEffectiveDateSaving.value = false;
  }
}
function deactivate(id: string) {
  deactivationParticipantId.value = id;
  deactivationDraft.value = { sceneKey: "project_participating_company_deactivate", target: { entityType: "project_participating_company", entityId: id }, values: {} };
  deactivationErrors.value = []; deactivationError.value = ""; deactivationVisible.value = true;
}
async function confirmDeactivate() {
  if (deactivationSaving.value) return;
  const projectId = props.projectId;
  const expectedGeneration = projectGeneration;
  const participantId = deactivationParticipantId.value;
  const values = { ...deactivationDraft.value.values };
  deactivationSaving.value = true; deactivationErrors.value = []; deactivationError.value = "";
  try {
    const current = await fetchProjectOperatingProfile(projectId);
    if (!ownsProject(projectId, expectedGeneration)) return;
    const operationAllowed = current.canManageMasterData && Boolean(current.deactivationDefinition);
    if (!operationAllowed) throw new Error("当前用户不能停止参与公司新增业务");
    profile.value = current;
    if (!current.deactivationDefinition) throw new Error("当前参与公司停止规则不可用");
    const payload = { endedOn: String(values.endedOn ?? ""), changeReason: String(values.changeReason ?? ""), definitionVersion: current.deactivationDefinition.version };
    const validation = await validateProjectParticipatingCompanyDeactivation(projectId, participantId, payload);
    if (!ownsProject(projectId, expectedGeneration)) return;
    deactivationErrors.value = validation.errors;
    if (!validation.valid) return;
    await deactivateProjectParticipatingCompany(projectId, participantId, payload);
    if (!ownsProject(projectId, expectedGeneration)) return;
    deactivationVisible.value = false;
    deactivationError.value = "";
    await load();
    if (ownsProject(projectId, expectedGeneration)) ok("已停止该公司新增业务");
  } catch (error) { if (ownsProject(projectId, expectedGeneration)) deactivationError.value = formatUnknownApiError(error, "停止参与公司新增业务失败"); }
  finally { if (ownsProject(projectId, expectedGeneration)) deactivationSaving.value = false; }
}
async function remove(id: string) {
  const projectId = props.projectId;
  const expectedGeneration = projectGeneration;
  try {
    const current = await fetchProjectOperatingProfile(projectId);
    if (!ownsProject(projectId, expectedGeneration)) return;
    const operationAllowed = current.canManageMasterData;
    if (!operationAllowed) throw new Error("当前用户不能删除项目参与公司");
    profile.value = current;
    await removeProjectParticipatingCompany(projectId, id);
    if (!ownsProject(projectId, expectedGeneration)) return;
    await load();
    if (ownsProject(projectId, expectedGeneration)) ok("参与公司已删除");
  } catch (error) { if (ownsProject(projectId, expectedGeneration)) fail(error); }
}
async function saveConstructionEnterprise() {
  if (savingConstruction.value || !profile.value?.canManageMasterData || effectiveContractingMode.value === "self_operated" || profile.value.constructionEnterprise?.isLocked || !constructionDefinition.value) return;
  const projectId = props.projectId;
  const expectedGeneration = projectGeneration;
  const values = { ...constructionDraft.value.values };
  savingConstruction.value = true;
  constructionErrors.value = [];
  message.value = "";
  try {
    const current = await fetchProjectOperatingProfile(projectId);
    if (!ownsProject(projectId, expectedGeneration)) return;
    const operationAllowed = current.canManageMasterData && resolveProjectContractingMode(current) !== "self_operated" && !current.constructionEnterprise?.isLocked;
    if (!operationAllowed) throw new Error("当前用户不能设置施工企业");
    profile.value = current;
    const definition = await fetchBusinessEntryDefinition("project_construction_enterprise", { scope: "project", projectId }, { entityType: "project", entityId: projectId }, "edit");
    if (!ownsProject(projectId, expectedGeneration)) return;
    if (definition.key !== "project_construction_enterprise") throw new Error("施工企业填写规则暂不可用，请刷新后重试");
    constructionDefinition.value = definition;
    const validation = await validateBusinessEntryDraft({ scope: "project", projectId }, {
      sceneKey: definition.key, definitionVersion: definition.version,
      target: { entityType: "project", entityId: projectId }, values
    }, "edit");
    if (!ownsProject(projectId, expectedGeneration)) return;
    constructionErrors.value = validation.errors;
    if (!validation.valid) return;
    const { businessPartyVersionId, effectiveFrom, changeReason } = validation.values;
    if (typeof businessPartyVersionId !== "string" || typeof effectiveFrom !== "string" || typeof changeReason !== "string") throw new Error("请检查施工企业填写内容");
    await assignProjectConstructionEnterprise(projectId, { businessPartyVersionId, effectiveFrom: `${effectiveFrom}T00:00:00.000Z`, changeReason });
    if (!ownsProject(projectId, expectedGeneration)) return;
    await load();
    if (ownsProject(projectId, expectedGeneration)) ok("施工企业已保存");
  } catch (error) { if (ownsProject(projectId, expectedGeneration)) fail(error); }
  finally { if (ownsProject(projectId, expectedGeneration)) savingConstruction.value = false; }
}
async function saveSelfOperatedGeneralContractor() {
  if (savingSelfOperated.value || !profile.value?.canManageMasterData || effectiveContractingMode.value !== "unconfigured" || !selfOperatedDefinition.value) return;
  const projectId = props.projectId;
  const expectedGeneration = projectGeneration;
  const values = { ...selfOperatedDraft.value.values };
  savingSelfOperated.value = true;
  selfOperatedErrors.value = [];
  message.value = "";
  try {
    const current = await fetchProjectOperatingProfile(projectId);
    if (!ownsProject(projectId, expectedGeneration)) return;
    const operationAllowed = current.canManageMasterData && resolveProjectContractingMode(current) === "unconfigured";
    if (!operationAllowed) throw new Error("当前用户不能绑定我方自营总包公司");
    profile.value = current;
    const definition = await fetchBusinessEntryDefinition("project_self_operated_general_contractor", { scope: "project", projectId }, { entityType: "project", entityId: projectId }, "edit");
    if (!ownsProject(projectId, expectedGeneration)) return;
    if (definition.key !== "project_self_operated_general_contractor") throw new Error("我方自营总包填写规则暂不可用，请刷新后重试");
    selfOperatedDefinition.value = definition;
    const validation = await validateBusinessEntryDraft({ scope: "project", projectId }, {
      sceneKey: definition.key, definitionVersion: definition.version,
      target: { entityType: "project", entityId: projectId }, values
    }, "edit");
    if (!ownsProject(projectId, expectedGeneration)) return;
    selfOperatedErrors.value = validation.errors;
    if (!validation.valid) return;
    const { companyEntityId, effectiveFrom, changeReason } = validation.values;
    if (typeof companyEntityId !== "string" || typeof effectiveFrom !== "string" || typeof changeReason !== "string") throw new Error("请检查我方自营总包填写内容");
    await assignProjectSelfOperatedGeneralContractor(projectId, { companyEntityId, effectiveFrom, changeReason });
    if (!ownsProject(projectId, expectedGeneration)) return;
    await load();
    if (!ownsProject(projectId, expectedGeneration)) return;
    selfOperatedDraft.value = { sceneKey: "project_self_operated_general_contractor", values: {} };
    ok("已绑定我方自营总包公司，并同步加入参与公司名单");
  } catch (error) { if (ownsProject(projectId, expectedGeneration)) fail(error); }
  finally { if (ownsProject(projectId, expectedGeneration)) savingSelfOperated.value = false; }
}
watch(() => props.projectId, () => { projectGeneration += 1; resetProjectForms(); load(); }); onMounted(load);
</script>

<style scoped>
.profile-panel {
  display: flex;
  width: 100%;
  padding-top: var(--jg-space-md);
}
.profile-readonly {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
}
.mode-switch {
  margin-bottom: var(--jg-space-md);
  max-width: 100%;
}
.construction-form {
  display: grid;
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-md);
}
.adjust-effective-date-body {
  width: 100%;
}
.protected-participant-note {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}
.inline-form {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr)) auto;
  align-items: end;
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-md);
}
@container jg-page (max-width: 840px) {
  .inline-form {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 767px) {
  .inline-form {
    grid-template-columns: 1fr;
  }
  .mode-switch {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    width: 100%;
    gap: var(--jg-space-xs);
  }
  .mode-switch :deep(.t-radio-group__bg-block) {
    display: none;
  }
  .mode-switch :deep(.t-radio-button) {
    width: 100%;
    height: auto;
    min-height: var(--jg-layout-control-min-height);
    padding-block: var(--jg-space-xs);
    white-space: normal;
    text-align: center;
  }
  .mode-switch :deep(.t-radio-button::before) {
    display: none;
  }
  .mode-switch :deep(.t-radio-button.t-is-checked) {
    background: var(--jg-color-bg-surface);
    border-radius: var(--jg-radius-control);
    color: var(--jg-color-text-primary);
  }
}
</style>
