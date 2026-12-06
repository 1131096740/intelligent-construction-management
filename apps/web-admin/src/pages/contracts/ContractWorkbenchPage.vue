<template>
  <section
    class="workbench-page jg-responsive-workspace"
    data-jg-scroll-owner="child"
  >
    <section
      v-if="directRegistration.visible.value"
      class="create-panel"
      aria-label="正式登记已签合同"
    >
      <t-alert
        v-if="directRegistration.message.value"
        theme="info"
        :message="directRegistration.message.value"
      />
      <div class="create-actions">
        <t-button
          v-if="directRegistration.available.value && !directRegistration.pending.value"
          theme="primary"
          :disabled="!directRegistration.canConfirm.value"
          @click="directRegistrationConfirmVisible = true"
        >
          正式登记
        </t-button>
        <t-button
          v-if="directRegistration.pending.value"
          variant="outline"
          :disabled="!directRegistration.canQuery.value"
          @click="directRegistration.query()"
        >
          查询原登记结果
        </t-button>
        <t-button
          v-if="directRegistration.pending.value && directRegistration.available.value"
          variant="outline"
          :disabled="!directRegistration.canContinue.value"
          @click="directRegistration.query(true)"
        >
          按原请求继续
        </t-button>
      </div>
      <t-dialog
        v-model:visible="directRegistrationConfirmVisible"
        header="确认正式登记已签合同"
        :confirm-btn="{ content: '确认登记', disabled: !directRegistration.canConfirm.value }"
        @confirm="confirmDirectRegistration"
      >
        请确认已保存的签章原件与纸面合同一致。正式登记完成后合同即生效。
      </t-dialog>
    </section>

    <!-- Draft-creation flow for /contracts/new ------------------------------->
    <div
      v-if="isNewDraft"
      class="create-panel create-panel--new"
    >
      <h1>新建合同</h1>
      <p class="create-hint">
        先选项目和业务类型开始填写；合同关系独立选择，资料不完整也可保留草稿。
      </p>
      <p
        v-if="projectOptionsLoaded && !projectOptions.length"
        class="create-hint warning"
      >
        当前账号暂无可新建合同的项目，请联系合同部主管或管理员分配项目岗位。
      </p>

      <div class="create-fields">
        <label class="field">
          <span class="field-label">项目</span>
          <t-select
            :value="initializeDraft.projectId.value"
            :options="projectOptions"
            placeholder="选择项目"
            :disabled="creating || initializeDraft.creationResultUnknown.value"
            @change="onProjectChange"
          />
        </label>
      </div>
      <div class="create-fields">
        <label class="field">
          <span class="field-label">业务类型</span>
          <t-select :value="initializeDraft.contractTypeKey.value" :options="contractTypeOptions" placeholder="选择业务类型" :disabled="creating || initializeDraft.creationResultUnknown.value" @change="onContractTypeChange" />
        </label>
        <label class="field">
          <span class="field-label">合同金额上限</span>
          <t-select :value="initializeDraft.amountLimitType.value" :options="amountLimitTypeOptions" :disabled="creating || initializeDraft.creationResultUnknown.value" @change="onAmountLimitTypeChange" />
        </label>
        <label class="field">
          <span class="field-label">合同关系</span>
          <t-select :value="initializeDraft.relationship.value || undefined" :options="relationshipOptions" placeholder="可先留空，生成前选择" :disabled="creating || initializeDraft.creationResultUnknown.value" @change="initializeDraft.setRelationship" />
        </label>
      </div>
      <div v-if="initializeDraft.relationship.value === 'outside' || initializeDraft.relationship.value === 'upward'" class="create-fields">
        <div class="field">
          <span class="field-label">办理方式</span>
          <t-radio-group
            :value="initializeDraft.handlingMode.value"
            :disabled="creating || initializeDraft.creationResultUnknown.value"
            @change="initializeDraft.setHandlingMode"
          >
            <t-radio value="generated">起草新合同</t-radio>
            <t-radio
              value="direct_signed"
              :disabled="initializeDraft.relationship.value === 'upward' && !initializeDraft.upwardDirectAvailable.value"
            >已签合同资料</t-radio>
          </t-radio-group>
          <p v-if="initializeDraft.relationship.value === 'upward' && !initializeDraft.upwardDirectAvailable.value" class="create-hint">当前项目暂不能办理对上已签资料</p>
        </div>
      </div>
      <p v-if="initializeDraft.handlingMode.value === 'direct_signed'" class="create-hint">
        记录已签合同的原编号、双方、条款和签章原件，保存后可继续补充资料。
      </p>
      <p v-else class="create-hint">起草只保存未提交资料。进入工作台后补充合同名称和甲乙方，再手动选择模板；不发起审批或生成正式合同。</p>
      <div class="create-actions">
        <t-button theme="primary" :loading="creating" :disabled="!initializeDraft.canCreate.value" @click="onCreateDraft">创建草稿</t-button>
        <t-button v-if="initializeDraft.creationResultUnknown.value" variant="outline" @click="router.push('/首页')">前往首页核对我的草稿</t-button>
      </div>
      <p v-if="errorMessage" class="error-text">{{ errorMessage }}</p>
      <t-alert v-if="initializeDraft.creationResultUnknown.value" theme="warning" message="创建结果待核对，请先在我的草稿确认是否已创建。" />
    </div>

    <DirectPendingDraftSection
      v-else-if="directPending"
      :key="route.fullPath + ':' + authStore.user?.id"
      :contract-id="contractId"
      :version-id="authoritySnapshot?.contractVersionId ?? ''"
      :source-state="directPending"
      :registration-enabled="directRegistration.available.value"
      :aggregate="aggregateModel"
      :upward-subjects="directUpwardSubjects"
      :saved-file-ids="directSavedFileIds"
      :capture-read-context="captureDirectReadContext"
      :upload-original="uploadDirectOriginal"
      :disabled="!canEdit || !online || pendingSaveResult || saveState === 'saving' || directRegistration.locked.value"
      :online="online"
      :can-refresh="Boolean(online && !canEdit && !pendingSaveResult && !pendingLocalRecovery && directSourceEditable && directOwned && !directRegistration.locked.value)"
      :read-only-message="directReadOnlyMessage"
      :saving="saveState === 'saving'"
      :saved="saveState === 'saved'"
      :saved-then-updated="directSaveSuperseded"
      :dirty="isDirty"
      :pending-result="pendingSaveResult"
      :checking="checkingSaveResult"
      :error="saveError"
      @patch-draft="patchDirectDraft"
      @set-payment-terms="setDirectPaymentTerms"
      @set-parties="setDirectParties"
      @set-attachments="setDirectAttachments"
      @save="saveNow"
      @check-result="checkSaveResult"
      @refresh="loadExisting"
    />
    <div v-else-if="!workbench && !exactVersionError" class="create-panel">
      <t-alert v-if="errorMessage" theme="error" :message="errorMessage" />
      <p v-else>正在读取当前合同草稿</p>
    </div>

    <!-- Workbench shell for an existing contract ----------------------------->
    <div
      v-else
      class="workbench-shell"
      :class="{ 'draft-workbench-layout': draftWorkbenchLayout }"
    >
      <t-alert
        v-if="exactVersionError"
        theme="error"
        class="exact-version-error"
      >
        <template #message>
          <div class="alert-action-row">
            <span>{{ exactVersionError }}</span>
            <t-button
              size="small"
              variant="outline"
              @click="historicalTakeoverRouteRequired
                ? returnToHistoricalTakeover()
                : returnToContractDetail()"
            >
              {{ historicalTakeoverRouteRequired ? "返回历史合同接管" : "返回合同详情" }}
            </t-button>
          </div>
        </template>
      </t-alert>
      <header
        v-if="!exactVersionError"
        class="status-bar"
      >
        <div class="status-left">
          <h1 class="contract-title">
            {{ workbench?.contract.name || "合同工作台" }}
          </h1>
          <span class="contract-code">{{ workbench?.contract.temporaryCode ?? "" }}</span>
          <small
            v-if="draftWorkbenchLayout && mobileWorkbenchPane !== 'progress' && workbench?.version.signingSubjectType === 'draft_unconfirmed'"
            class="contract-code"
          >
            待补充（未提交草稿）
          </small>
        </div>
        <div class="status-right">
          <div
            class="save-feedback"
            aria-live="polite"
          >
            <span
              :class="['autosave-status', autosaveTone]"
              data-testid="contract-draft-save-status"
            >
              {{ autosaveLabel }}
            </span>
            <small
              v-if="saveReceiptText"
              class="save-receipt"
              data-testid="contract-draft-save-receipt"
            >
              {{ saveReceiptText }}
            </small>
            <small
              v-if="manualSaveMessage"
              class="manual-save-message"
              data-testid="contract-draft-manual-save-message"
            >
              {{ manualSaveMessage }}
            </small>
            <small v-if="saveError" class="save-error" data-testid="contract-draft-save-error">{{ saveError }}</small>
          </div>
          <t-button
            v-if="canTransfer"
            size="small"
            variant="outline"
            :disabled="writeLocked"
            @click="transferVisible = true"
          >
            转移负责人
          </t-button>
          <t-button
            v-if="contractDraftOperationAvailableActions.includes('save_contract_draft')"
            size="small"
            variant="outline"
            :disabled="editorDisabled || pendingSaveResult || !online"
            :loading="saveState === 'saving'"
            @click="onSave"
          >
            保存草稿
          </t-button>
          <t-button v-if="pendingSaveResult" :loading="checkingSaveResult" :disabled="!online" @click="checkSaveResult">
            核对保存结果
          </t-button>
          <t-button
            v-if="draftWorkbenchLayout && !focusedBillKey && mobileWorkbenchPane !== 'document'"
            size="small"
            variant="outline"
            @click="selectWorkbenchSection('negotiation_documents')"
          >
            {{ workbench?.version.layoutTemplateVersionId ? "查看正文" : "选择正文模板" }}
          </t-button>
          <t-button
            v-if="contractDraftOperationAvailableActions.includes('submit_contract_draft')"
            size="small"
            theme="primary"
            :loading="submissionBusy"
            :disabled="writeLocked"
            @click="requestSubmission"
          >
            提交审批
          </t-button>
        </div>
      </header>

      <t-alert
        v-if="submissionMessage"
        :theme="submissionMessageTone"
        :message="submissionMessage"
      />

      <t-alert
        v-if="pendingSubmissionResult"
        theme="warning"
        message="提交结果待核对，请保留当前内容，暂不重复提交。"
      >
        <template #operation>
          <t-button
            :loading="checkingSubmissionResult"
            :disabled="!online"
            @click="checkSubmissionOutcome"
          >
            核对提交结果
          </t-button>
        </template>
      </t-alert>

      <t-alert
        v-if="workbench?.draftSubmissionUnavailableReason"
        theme="warning"
        title="草稿已保留，暂不能提交审批"
        :message="workbench.draftSubmissionUnavailableReason"
      />

      <t-alert
        v-if="workbench && editable && !canEdit && !pendingSubmissionResult"
        theme="warning"
        title="当前页面只读"
        :message="leaseReadonlyMessage"
        class="workbench-governance-alert"
      >
        <template
          v-if="
            leaseCanTakeOver &&
              contractDraftOperationAvailableActions.includes(
                'take_over_contract_draft_edit_lease'
              )
          "
          #operation
        >
          <t-button
            size="small"
            variant="outline"
            @click="requestLeaseTakeover"
          >
            主管接管编辑
          </t-button>
        </template>
      </t-alert>

      <t-alert
        v-if="pendingLocalRecovery"
        theme="warning"
        :title="localRecoveryError ? '本机副本已被安全阻止' : '发现旧服务端修订上的本机副本'"
        :message="localRecoveryError || '服务端修订已更新，系统没有自动覆盖当前数据。请先比较，再决定恢复本机副本或放弃副本。'"
        class="workbench-governance-alert"
      >
        <template #operation>
          <t-space>
            <t-button
              size="small"
              :disabled="Boolean(localRecoveryError) || pendingSubmissionResult || submissionBusy || governanceMutationLocked"
              @click="restorePendingLocalRecovery"
            >
              恢复本机副本
            </t-button>
            <t-button
              size="small"
              variant="outline"
              :disabled="pendingSubmissionResult || submissionBusy || governanceMutationLocked"
              @click="discardLocalRecovery"
            >
              放弃本机副本
            </t-button>
          </t-space>
        </template>
      </t-alert>

      <div
        v-if="workbench && (!draftWorkbenchLayout || mobileWorkbenchPane === 'progress')"
        class="workbench-summary"
      >
        <div class="summary-item">
          <span class="summary-label">这是什么合同</span>
          <strong>{{ contractTypeLabel(currentDraftBusinessType) }}</strong>
          <small>{{ workbench.contract.code ?? workbench.contract.temporaryCode }}</small>
        </div>
        <div class="summary-item">
          <span class="summary-label">现在卡在哪</span>
          <strong>{{ contractVersionStatusLabel(workbench.version.status) }}</strong>
          <small>{{ activeSectionLabel }}</small>
        </div>
        <div class="summary-item">
          <span class="summary-label">还缺什么</span>
          <strong>{{ readinessGapTitle }}</strong>
          <small>{{ readinessGapText }}</small>
        </div>
        <div class="summary-item">
          <span class="summary-label">当前能做什么</span>
          <strong>{{ nextActionTitle }}</strong>
          <small>{{ nextActionText }}</small>
        </div>
      </div>

      <section
        v-if="
          workbench &&
            (
              contractDraftActionEnabled('delete_pristine_draft') ||
              contractDraftActionEnabled('abandon_application') ||
              workbench.lifecycleBlockers?.length
            )
        "
        class="contract-draft-lifecycle-actions"
      >
        <t-alert
          v-for="reason in workbench.lifecycleBlockers ?? []"
          :key="reason"
          theme="warning"
          title="当前操作受阻"
          :message="reason"
        />
        <div class="contract-draft-lifecycle-buttons">
          <t-button
            v-if="contractDraftActionEnabled('delete_pristine_draft')"
            theme="danger"
            :disabled="contractDraftLifecycleActionBusy"
            @click="openDeletePristineDraft"
          >
            {{ deletePristineDraftConfig.label }}
          </t-button>
          <t-button
            v-if="contractDraftActionEnabled('abandon_application')"
            theme="danger"
            :disabled="contractDraftLifecycleActionBusy"
            @click="openAbandonApplication"
          >
            {{ abandonApplicationConfig.label }}
          </t-button>
        </div>
      </section>

      <t-alert
        v-if="workbench && !exactVersionError && isChangeVersion"
        :theme="changePolicy.valid ? 'info' : 'error'"
        class="change-workbench-banner"
      >
        <template #message>
          <div class="change-banner-content">
            <div>
              <strong>{{ changeMeta?.changeType === 'change' ? '合同变更草稿' : workbench?.version.status === 'draft' ? '补充协议草稿' : '补充协议（历史）' }}</strong>
              <span>基于合同 v{{ changeMeta?.baseVersion?.versionNo ?? '—' }}；只有归档确认后才会替代当前有效版本。旧文件、审批和归档记录不会复制到本草稿。</span>
            </div>
            <div class="change-banner-metrics">
              <span>基版金额 {{ moneyText(changeMeta?.baseVersion?.amountCents) }}</span>
              <span>当前投影 {{ workbench?.version.numericProtocolVersion === 2 ? workbench.version.amountYuan == null ? "待确定" : `${workbench.version.amountYuan} 元` : moneyText(workbench?.version.amountCents) }}</span>
              <span>累计增加 {{ moneyText(changeMeta?.cumulativeIncreaseCents) }}</span>
              <span>累计减少 {{ moneyText(changeMeta?.cumulativeDecreaseCents) }}</span>
            </div>
            <div>
              <span>审批路线：{{ approvalRouteText }}</span>
              <span v-if="!changePolicy.valid">当前后端未返回有效变更白名单，字段和条款已全部只读。</span>
            </div>
          </div>
        </template>
      </t-alert>

      <div
        v-if="!exactVersionError && (draftWorkbenchLayout || !focusedBill)"
        v-show="draftWorkbenchLayout || !focusedBillKey"
        class="shell-body"
        :class="{
          'progress-pane': draftWorkbenchLayout && mobileWorkbenchPane === 'progress',
          'bill-focus-pane': draftWorkbenchLayout && focusedBillKey
        }"
      >
        <div
          class="mobile-pane-switch"
          role="group"
          aria-label="合同工作台视图"
        >
          <t-radio-group
            v-model="mobileWorkbenchPane"
            variant="default-filled"
          >
            <t-radio-button value="data">
              填写信息
            </t-radio-button>
            <t-radio-button value="document">
              合同正文
            </t-radio-button>
            <t-radio-button v-if="draftWorkbenchLayout" value="progress">
              办理进度
            </t-radio-button>
          </t-radio-group>
        </div>

        <main
          class="document-canvas-slot"
          :class="{ 'mobile-pane-hidden': mobileWorkbenchPane !== 'document' }"
        >
          <p
            v-if="!editable && workbench"
            class="readonly-banner"
          >
            当前状态（{{ contractVersionStatusLabel(workbench.version.status) }}）不可编辑，仅供查看。
          </p>

          <div v-if="draftWorkbenchLayout" id="draft-workbench-files" />
          <t-button
            v-if="showsWordEditor && (workbench?.version.layoutTemplateVersionId || isChangeVersion)"
            variant="text"
            size="small"
            class="document-mode-toggle"
            :loading="switchingDocumentMode"
            @click="toggleDocumentMode"
          >
            {{ showLegacyBody ? "返回在线正文" : "打开原版式文书" }}
          </t-button>
          <ContractWordEditor
            v-if="showsWordEditor && workbench"
            v-show="!showLegacyBody"
            :key="workbench.version.id"
            ref="wordEditor"
            :contract-version-id="workbench.version.id"
            :form-revision="savedRevision"
            :disabled="editorDisabled || writeLocked"
            :prepare-form="saveNow"
            @dirty-change="wordBodyDirty = $event"
            @saved="recordSavedRichBody"
          />
          <ContractRichApprovalSubmitPanel
            v-if="showsWordEditor && !showLegacyBody && !isChangeVersion && workbench?.version.status === 'draft' && canEdit"
            :key="workbench.version.id"
            :contract-version-id="workbench.version.id"
            :attachments="aggregateModel.attachments"
            :form-saved="savedRevision > 0 && !isDirty"
            :body-saved="Boolean(wordEditor?.body)"
            :pdf-ready="Boolean(wordEditor?.body?.pdfFileId) && !wordBodyDirty"
            :disabled="editorDisabled || writeLocked || !online || Boolean(wordEditor?.busy) || pendingSaveResult"
            :persist="persistCounterpartyScans"
            :submit="richApprovalSupported ? submitRichApproval : undefined"
            :submission-guidance="richSubmissionGuidance"
            :open-submission-document="workbench.version.layoutTemplateVersionId ? toggleDocumentMode : undefined"
            @download-pdf="wordEditor?.requestPdf(true)"
          />
          <ContractBodyEditor
            v-if="(!showsWordEditor || showLegacyBody) && workbench?.version.status === 'draft' && workbench.version.numericProtocolVersion === 2"
            :contract-version-id="workbench.version.id"
            :draft-revision="savedRevision"
            :layout-template-version-id="workbench.version.layoutTemplateVersionId ?? null"
            :edit-plan="model.extraDraftData.documentBody"
            :disabled="editorDisabled"
            :saving="saveState === 'saving'"
            :review-disabled="isDirty || pendingSaveResult || checkingSaveResult || !online || bodyBlankReviewChecking"
            :paper-disabled="isDirty || pendingSaveResult || checkingSaveResult || !online || saveState === 'saving' || bodyBlankReviewChecking"
            :blank-review-receipt="bodyBlankReviewReceipt"
            @review-blanks="requestBodyBlankReview"
            @update="updateBodyPlan"
            @save="saveNow"
          />
          <ContractDocumentCanvas
            v-else-if="!showsWordEditor || showLegacyBody"
            :contract-name="workbench?.contract.name ?? ''"
            :document-content-revision="workbench?.version.documentContentRevision ?? 0"
            :document-content-fingerprint="workbench?.version.documentContentFingerprint ?? null"
            :documents="canvasDocuments"
            @open-documents="selectWorkbenchSection('negotiation_documents')"
          />
        </main>

        <aside
          class="business-sidebar"
          :class="{ 'mobile-pane-hidden': mobileWorkbenchPane === 'document' }"
        >
          <ContractWorkbenchSectionNav
            :class="{ 'jg-workspace-scroll': draftWorkbenchLayout }"
            :active-id="activeSection"
            @select="selectWorkbenchSection"
          />

          <section class="business-editor">
            <div class="business-editor-head">
              <div>
                <h2>业务信息</h2>
                <p>{{ activeSectionHint }}</p>
              </div>
            </div>

            <div
              id="contract-workbench-sections"
              class="workbench-sections"
            >
              <component
                :is="draftWorkbenchLayout ? 'details' : 'section'"
                :id="contractWorkbenchSectionAnchorId('inspection')"
                class="workbench-section-card inspection-section"
                data-section-id="inspection"
                :open="draftWorkbenchLayout ? mobileWorkbenchPane === 'progress' : undefined"
              >
                <summary v-if="draftWorkbenchLayout">资料检查</summary>
                <ContractWorkbenchIssueList
                  :readiness="workbench?.readiness ?? emptyReadiness"
                  :location-message="issueLocationMessage"
                  @locate="locateReadinessIssue"
                />
              </component>

              <section
                :id="contractWorkbenchSectionAnchorId('basic')"
                class="workbench-section-card basic-section"
                data-section-id="basic"
              >
                <Teleport defer to="#draft-workbench-basic-details" :disabled="!draftWorkbenchLayout">
                  <div
                    v-if="workbench && !isChangeVersion"
                    class="migration-control"
                  >
                    <span class="migration-label">变更合同类型</span>
                    <t-select
                      :value="workbench.contract.contractTypeKey"
                      :options="contractTypeOptions"
                      :disabled="editorDisabled || migrationBusy || !contractDraftOperationAvailableActions.includes('preview_contract_type_change')"
                      placeholder="切换合同类型"
                      @change="onExistingTypeChange"
                    />
                    <span class="migration-hint">切换前先预览数据迁移，确认后才会应用。</span>
                  </div>
                </Teleport>
                <ContractOverviewSection v-if="!draftWorkbenchLayout" :workbench="workbench" />
                <ContractBasicSection
                  mode="basic"
                  :compact="compactDraftHeader"
                  :project-label="draftProjectLabel"
                  :parties="aggregateModel.parties"
                  :definition="workbench?.businessEntry?.definition"
                  :model="model"
                  :disabled="editorDisabled"
                  :name-disabled="editorDisabled || (isChangeVersion && !changePolicy.editableFieldKeys.includes(CONTRACT_NAME_DRAFT_KEY))"
                  :company-disabled="editorDisabled || isChangeVersion"
                  :settlement-mode="workbench?.settlementMode ?? emptySettlementMode"
                  :settlement-mode-busy="settlementModeConfirming"
                  @update="applyPatch"
                  @confirm-settlement-mode="onConfirmSettlementMode"
                />
              </section>

              <div v-if="draftWorkbenchLayout" id="draft-workbench-bill">
                <template v-if="!focusedBill">
                  <h2 class="empty-bill-title">合同清单</h2>
                  <p class="section-empty">当前合同模板未定义清单。</p>
                </template>
              </div>

              <component
                :is="draftWorkbenchLayout ? 'details' : 'section'"
                :id="contractWorkbenchSectionAnchorId('parties')"
                class="workbench-section-card"
                data-section-id="parties"
              >
                <summary v-if="draftWorkbenchLayout">签约主体</summary>
                <ContractPartySection
                  :parties="aggregateModel.parties"
                  :quick-fields="compactDraftHeader"
                  :contract-version-id="workbench?.version.id ?? ''"
                  :disabled="editorDisabled || isChangeVersion"
                  @update:parties="updateParties"
                  @edited="markDirty('parties')"
                />
              </component>

              <component
                :is="draftWorkbenchLayout ? 'details' : 'section'"
                :id="contractWorkbenchSectionAnchorId('professional')"
                class="workbench-section-card"
                data-section-id="professional"
              >
                <summary v-if="draftWorkbenchLayout">专业资料</summary>
                <ContractProfessionalFieldsSection
                  :model="model"
                  :workbench="workbench"
                  :disabled="editorDisabled || (isChangeVersion && !changePolicy.valid)"
                  :editable-keys="isChangeVersion ? changePolicy.editableFieldKeys : undefined"
                  @update="applyPatch"
                />
              </component>

              <component
                :is="draftWorkbenchLayout ? 'details' : 'section'"
                :id="contractWorkbenchSectionAnchorId('bill_tax')"
                class="workbench-section-card pricing-sections"
                data-section-id="bill_tax"
              >
                <summary v-if="draftWorkbenchLayout">计价与税务</summary>
                <div v-if="draftWorkbenchLayout" id="draft-workbench-basic-details" />
                <ContractTaxFactsSection
                  :model="model"
                  :workbench="workbench"
                  :disabled="editorDisabled || isChangeVersion"
                  @update="applyPatch"
                />
                <ContractPricingSection
                  :model="model"
                  :workbench="workbench"
                  :disabled="editorDisabled || isChangeVersion"
                  @update="applyPatch"
                />
                <ContractBillsSection
                  :workbench="billWorkbench"
                  :show-heading="!draftWorkbenchLayout"
                  :disabled="editorDisabled"
                  @edit="openBillFocus($event)"
                  @import="openBillFocus($event, true)"
                />
                <ContractBillTransitionsSection
                  v-if="isChangeVersion"
                  :contract-version-id="workbench?.version.id ?? ''"
                  :revision="workbench?.version.draftRevision ?? 0"
                  :can-save="contractDraftOperationAvailableActions.includes('save_contract_bill_transitions')"
                  :can-discard="contractDraftOperationAvailableActions.includes('discard_contract_bill_transitions')"
                  :can-confirm="contractDraftOperationAvailableActions.includes('confirm_contract_bill_transitions')"
                  @changed="reloadCurrent"
                />
              </component>

              <component
                :is="draftWorkbenchLayout ? 'details' : 'section'"
                :id="contractWorkbenchSectionAnchorId('settlement_payment')"
                class="workbench-section-card"
                data-section-id="settlement_payment"
              >
                <summary v-if="draftWorkbenchLayout">结算与付款约定</summary>
                <ContractBasicSection
                  mode="settlement"
                  :settlement-definition="workbench?.settlementModeEntry?.definition"
                  :model="model"
                  :disabled="editorDisabled"
                  :settlement-mode="workbench?.settlementMode ?? emptySettlementMode"
                  :settlement-mode-busy="settlementModeConfirming"
                  @update="applyPatch"
                  @confirm-settlement-mode="onConfirmSettlementMode"
                />
                <ContractPaymentTermsSection
                  :model="model"
                  :contract-type-key="workbench?.contract.contractTypeKey ?? ''"
                  :settlement-mode="workbench?.settlementMode.value"
                  :disabled="editorDisabled || isChangeVersion"
                  @update="applyPatch($event, 'payment_terms')"
                />
              </component>

              <component
                :is="draftWorkbenchLayout ? 'details' : 'section'"
                :id="contractWorkbenchSectionAnchorId('clauses')"
                class="workbench-section-card"
                data-section-id="clauses"
              >
                <summary v-if="draftWorkbenchLayout">原草稿条款</summary>
                <ContractClausesSection
                  :model="model"
                  :readiness="workbench?.readiness"
                  :disabled="editorDisabled || (isChangeVersion && !changePolicy.valid)"
                  :editable-keys="isChangeVersion ? changePolicy.editableClauseKeys : undefined"
                  @update="applyPatch"
                />
              </component>

              <component
                :is="draftWorkbenchLayout ? 'details' : 'section'"
                :id="contractWorkbenchSectionAnchorId('attachments')"
                class="workbench-section-card document-governance-flow"
                data-section-id="attachments"
              >
                <summary v-if="draftWorkbenchLayout">附件资料</summary>
                <ContractAuthorizationSection
                  v-if="governedWorkbench"
                  :workbench="governedWorkbench"
                  :disabled="editorDisabled"
                  :prepare-mutation="prepareGovernanceMutation"
                  :complete-mutation="completeGovernanceMutation"
                />
                <ContractCounterpartySignedFilesPanel
                  v-if="governedWorkbench"
                  :workbench="governedWorkbench"
                  :disabled="editorDisabled"
                  :prepare-mutation="prepareGovernanceMutation"
                  :complete-mutation="completeGovernanceMutation"
                />
                <div class="attachment-schema">
                  <h2>模板附件要求</h2>
                  <p
                    v-if="!attachmentSchemaStatus.length"
                    class="section-empty"
                  >
                    当前模板没有额外附件槽位。
                  </p>
                  <div
                    v-for="attachment in attachmentSchemaStatus"
                    :key="attachment.key"
                    class="attachment-schema-row"
                  >
                    <div>
                      <strong>{{ attachment.name }}</strong>
                      <small>{{ attachment.required ? "提交前必须补齐" : "按业务需要补充" }}</small>
                    </div>
                    <t-tag
                      size="small"
                      variant="light"
                      :theme="attachment.attached ? 'success' : attachment.required ? 'warning' : 'default'"
                    >
                      {{ attachment.attached ? "已关联" : "尚未关联" }}
                    </t-tag>
                  </div>
                </div>
              </component>

              <component
                :is="draftWorkbenchLayout ? 'details' : 'section'"
                :id="contractWorkbenchSectionAnchorId('negotiation_documents')"
                class="workbench-section-card document-governance-flow"
                data-section-id="negotiation_documents"
              >
                <summary v-if="draftWorkbenchLayout">文档与办理要求</summary>
                <Teleport defer to="#draft-workbench-files" :disabled="!draftWorkbenchLayout">
                  <ContractDocumentsSection
                    :workbench="workbench"
                    :layout-template-version-id="model.layoutTemplateVersionId"
                    :draft-business-type="currentDraftBusinessType"
                    @update:layout-template-version-id="updateLayoutTemplateVersion"
                    :disabled="editorDisabled"
                    :prepare-mutation="prepareGovernanceMutation"
                    :complete-mutation="completeGovernanceMutation"
                    @reload="reloadCurrent"
                  />
                </Teleport>
                <section
                  class="submission-section"
                  aria-label="合同提交就绪"
                >
                  <div>
                    <strong>提交就绪</strong>
                    <span>提交前会先保存未保存修改，再重新检查当前修订。</span>
                  </div>
                  <span>保存仅保留草稿，不发起审批或形成正式业务；正式编号在首次提交审批时生成。</span>
                </section>
              </component>

              <section
                :id="contractWorkbenchSectionAnchorId('flow_history')"
                class="workbench-section-card flow-history"
                data-section-id="flow_history"
              >
                <h2>流程记录</h2>
                <ContractOverviewSection v-if="draftWorkbenchLayout && mobileWorkbenchPane === 'progress'" :workbench="workbench" />
                <dl class="flow-history-facts">
                  <div>
                    <dt>当前状态</dt>
                    <dd>{{ contractVersionStatusLabel(workbench?.version.status ?? "") }}</dd>
                  </div>
                  <div>
                    <dt>草稿修订</dt>
                    <dd>{{ workbench?.version.draftRevision ?? 0 }}</dd>
                  </div>
                  <div>
                    <dt>审批路线</dt>
                    <dd>{{ approvalRouteText }}</dd>
                  </div>
                </dl>
                <t-alert
                  theme="info"
                  message="工作台只展示当前草稿版本事实；本轮审批与完整操作记录继续在合同详情中只读查看。"
                />
                <t-button
                  variant="outline"
                  @click="returnToContractDetail"
                >
                  查看合同详情
                </t-button>
              </section>
            </div>
          </section>
        </aside>
      </div>
      <Teleport defer to="#draft-workbench-bill" :disabled="!draftWorkbenchLayout">
        <ContractBillFocusEditor
          v-if="!exactVersionError && focusedBill"
          :inline="inlineBill"
          :key="focusedBill.id"
          ref="billFocusEditorRef"
          :class="{ 'bill-focus-slot': !inlineBill }"
          :bill="focusedBill"
          :contract-version-id="workbench?.version.id ?? ''"
          :disabled="editorDisabled"
          :remote-disabled="writeLocked"
          :action-disabled="!contractDraftActionEnabled('contract-bill.remainder-cancellation')"
          :action-handler="executeFocusedBillRemainderCancellation"
          @close="requestBillFocusClose"
          @expand="openBillFocus(focusedBill.billKey)"
          @update:rows="updateFocusedBillRows"
          @edited="markDirty('bills')"
          @editor-input="setEditorInput"
          @temporary-values="temporaryBillValueCount = $event"
        />
      </Teleport>
    </div>

    <!-- Revision conflict resolution ---------------------------------------->
    <t-dialog
      :visible="saveState === 'conflict' && conflict !== null"
      header="检测到版本冲突"
      :close-on-overlay-click="false"
      :footer="false"
      @close="() => undefined"
    >
      <div class="conflict-body">
        <p>该草稿已被其他会话更新。请选择保留哪一份数据：</p>
        <t-alert
          v-if="conflict?.serverLoading"
          theme="info"
          message="正在读取服务器版本，请稍候。"
        />
        <t-alert
          v-else-if="conflict?.serverLoadError"
          theme="error"
          title="服务器版本读取失败"
          :message="conflict.serverLoadError"
        />
        <div class="conflict-actions">
          <t-button
            v-if="conflict?.serverLoadError"
            variant="outline"
            :loading="conflict.serverLoading"
            @click="onRetryConflictServer"
          >
            重新读取服务器版本
          </t-button>
          <t-button
            theme="primary"
            :disabled="conflict?.server === null"
            @click="onKeepLocal"
          >
            保留本地修改并覆盖
          </t-button>
          <t-button
            variant="outline"
            :disabled="conflict?.server === null"
            @click="onLoadServer"
          >
            放弃本地，载入服务器版本
          </t-button>
        </div>
      </div>
    </t-dialog>

    <!-- Contract-type migration preview ------------------------------------->
    <t-dialog
      :visible="migrationVisible"
      header="合同类型迁移预览"
      :confirm-btn="{ content: '确认迁移', loading: migrationBusy, disabled: writeLocked }"
      cancel-btn="取消"
      :close-on-overlay-click="false"
      @confirm="onConfirmMigration"
      @close="onCancelMigration"
    >
      <div class="migration-preview">
        <p>
          将合同类型迁移为
          <strong>{{ contractTypeLabel(migrationTargetTypeKey) }}</strong>。请确认下列变更：
        </p>
        <ul class="migration-diff">
          <li>保留字段：{{ migrationDiffText("retainedFields") }}</li>
          <li>移除字段：{{ migrationDiffText("removedFields") }}</li>
          <li>新增默认字段：{{ migrationDiffText("addedDefaults") }}</li>
          <li>移除清单：{{ migrationDiffText("removedBills") }}</li>
          <li>新增清单：{{ migrationDiffText("addedBills") }}</li>
        </ul>
      </div>
    </t-dialog>

    <t-dialog
      v-model:visible="bodyBlankReviewVisible"
      header="检查正文空位"
      role="dialog"
      aria-label="检查正文空位"
      aria-modal="true"
      :footer="false"
      :close-on-overlay-click="false"
    >
      <p>
        请核对以下附加空位；仍未填写的内容可按约定继续补充，确认后可继续办理。
      </p>
      <ul v-if="bodyBlankReviewRequest?.remaining.length">
        <li
          v-for="entry in bodyBlankReviewRequest.remaining"
          :key="entry.positionId"
        >
          段落{{ entry.number }}：{{ entry.labels.join("、") }}
        </li>
      </ul>
      <p v-else>
        当前保存版本没有附加正文空位。
      </p>
      <t-alert
        v-if="bodyBlankReviewError"
        theme="error"
        :message="bodyBlankReviewError"
      />
      <t-button
        variant="outline"
        :disabled="bodyBlankReviewChecking"
        @click="cancelBodyBlankReview"
      >
        返回检查
      </t-button>
      <t-button
        :loading="bodyBlankReviewChecking"
        :disabled="!canConfirmBodyBlankReview"
        @click="confirmBodyBlankReview"
      >
        已检查，继续
      </t-button>
    </t-dialog>

    <t-dialog
      v-model:visible="templateSwitchVisible"
      header="更换模板"
      role="dialog"
      aria-label="更换模板"
      aria-modal="true"
      :footer="false"
      :close-on-overlay-click="false"
      @close="cancelTemplateSwitch"
    >
      <p>更换模板会重新生成正文，当前手工修改和新增条款将被覆盖。原正文会保留检查点。</p>
      <p>取消会保留当前模板和正文；确认后请核对保存回执。</p>
      <t-button
        variant="outline"
        @click="cancelTemplateSwitch"
      >
        取消
      </t-button>
      <t-button
        :disabled="!canConfirmTemplateSwitch"
        @click="confirmTemplateSwitch"
      >
        确认更换
      </t-button>
    </t-dialog>

    <SensitiveActionDialog
      v-model="submissionConfirmVisible"
      title="确认提交合同审批？"
      description="系统将保存当前资料，核对已检查的正文及同版Word和PDF，提交内部并联审批。双方签章在审批后线下办理。"
      confirm-text="确认提交审批"
      :loading="submissionBusy"
      :error="submissionError"
      @confirm="confirmSubmission"
    >
      <label class="field">
        <span>本次提交的生成文件</span>
        <t-select
          v-model="selectedSubmissionDocumentId"
          :options="submissionDocumentOptions"
          :disabled="submissionBusy"
          placeholder="选择已核对的Word和PDF"
        />
      </label>
    </SensitiveActionDialog>

    <SensitiveActionDialog
      v-model="leaseTakeoverVisible"
      title="确认接管合同草稿编辑？"
      description="接管后，原页面在下一次心跳或保存时会转为只读。该操作只开放给后端已授权的合同部主管。"
      confirm-text="确认接管"
      require-password
      :loading="leaseTakeoverBusy"
      :error="leaseTakeoverError"
      @confirm="confirmLeaseTakeover"
    />

    <SensitiveActionDialog
      v-if="contractDraftActionEnabled('delete_pristine_draft')"
      v-model="deletePristineDraftVisible"
      :title="deletePristineDraftConfig.label"
      :description="deletePristineDraftConfig.description"
      :confirm-text="deletePristineDraftConfig.confirmText"
      confirm-theme="danger"
      :require-reason="contractDraftActionRequiresComment('delete_pristine_draft')"
      :require-password="contractDraftActionRequiresPassword('delete_pristine_draft')"
      :loading="contractDraftLifecycleActionBusy"
      :error="deletePristineDraftError"
      @confirm="confirmDeletePristineDraft"
    >
      <dl class="contract-draft-lifecycle-subject">
        <div>
          <dt>业务编号</dt>
          <dd>{{ contractDraftActionSubject.businessCode }}</dd>
        </div>
        <div>
          <dt>业务名称</dt>
          <dd>{{ contractDraftActionSubject.name }}</dd>
        </div>
        <div>
          <dt>最后保存时间</dt>
          <dd>{{ contractDraftActionSubject.lastSavedAt }}</dd>
        </div>
        <div>
          <dt>影响范围</dt>
          <dd>{{ contractDraftActionSubject.impactScope }}</dd>
        </div>
      </dl>
    </SensitiveActionDialog>

    <SensitiveActionDialog
      v-if="contractDraftActionEnabled('abandon_application')"
      v-model="abandonApplicationVisible"
      :title="abandonApplicationConfig.label"
      :description="abandonApplicationConfig.description"
      :confirm-text="abandonApplicationConfig.confirmText"
      confirm-theme="danger"
      :require-reason="contractDraftActionRequiresComment('abandon_application')"
      :require-password="contractDraftActionRequiresPassword('abandon_application')"
      :loading="contractDraftLifecycleActionBusy"
      :error="abandonApplicationError"
      @confirm="confirmAbandonApplication"
    >
      <dl class="contract-draft-lifecycle-subject">
        <div>
          <dt>业务编号</dt>
          <dd>{{ contractDraftActionSubject.businessCode }}</dd>
        </div>
        <div>
          <dt>业务名称</dt>
          <dd>{{ contractDraftActionSubject.name }}</dd>
        </div>
        <div>
          <dt>最后保存时间</dt>
          <dd>{{ contractDraftActionSubject.lastSavedAt }}</dd>
        </div>
        <div>
          <dt>影响范围</dt>
          <dd>{{ contractDraftActionSubject.impactScope }}</dd>
        </div>
      </dl>
    </SensitiveActionDialog>

    <t-dialog
      v-model:visible="navigationConfirmVisible"
      role="dialog"
      aria-modal="true"
      :aria-label="navigationPrompt?.title"
      :header="navigationPrompt?.title ?? ''"
      :close-on-overlay-click="false"
      :close-on-esc-keydown="false"
      width="520px"
      :footer="false"
      @close="cancelPendingNavigation"
    >
      <div class="leave-confirm">
        <t-alert
          :theme="navigationPrompt?.tone ?? 'warning'"
          :title="navigationPrompt?.title ?? ''"
          :message="navigationPrompt?.message ?? ''"
        />
        <p v-if="temporaryBillValueCount" class="temporary-values-note">
          还有 {{ temporaryBillValueCount }} 项临时粘贴值，仅供本次核对，离开时会清除。
        </p>
        <div class="leave-confirm-actions">
          <t-button
            variant="outline"
            :disabled="navigationFlushBusy"
            @click="cancelPendingNavigation"
          >
            继续编辑
          </t-button>
          <t-button
            v-if="!billFocusClosePending && canLeaveDirectPending"
            variant="outline"
            :disabled="navigationFlushBusy"
            @click="leaveWithDirectPending"
          >
            保留本机输入并离开
          </t-button>
          <t-button
            v-if="billFocusClosePending"
            theme="primary"
            @click="confirmBillFocusClose"
          >
            清除临时值并返回合同
          </t-button>
          <t-button
            v-else-if="temporaryBillValueCount && !contractWorkbenchShouldBlockUnload(navigationState)"
            theme="primary"
            @click="confirmPendingNavigation"
          >
            清除临时值并离开
          </t-button>
          <t-button
            v-if="navigationPrompt?.canFlush"
            theme="primary"
            :loading="navigationFlushBusy"
            @click="flushNavigationAndLeave"
          >
            {{ navigationPrompt.actionLabel }}
          </t-button>
        </div>
      </div>
    </t-dialog>

    <!-- Ownership transfer --------------------------------------------------->
    <t-dialog
      v-model:visible="transferVisible"
      header="转移负责人"
      :on-confirm="onConfirmTransfer"
    >
      <label class="field">
        <span class="field-label">目标负责人</span>
        <t-select
          v-model="transferUserId"
          :options="transferUserOptions"
          :disabled="writeLocked"
          placeholder="选择接收人"
        />
      </label>
    </t-dialog>
  </section>
</template>

<script setup lang="ts">
import DirectPendingDraftSection from "./workbench/DirectPendingDraftSection.vue";
import { useDirectContractRegistration } from "./workbench/use-direct-contract-registration";
import { directPendingBusinessTypes, upwardSubjectOptions, type PendingSigningMarker } from "./workbench/direct-pending-draft";
import type { ContractDraftAttachmentModel, ContractDraftPaymentTermsModel, ContractDraftWorkbenchReadModel } from "../../api/contract-workbench.api";
import type {
  ContractReadinessResult,
  ContractSettlementMode,
  ContractWorkbenchReadModel
} from "@jiangkong/shared-domain";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch
} from "vue";
import { useRoute, useRouter } from "vue-router";
import { formatUnknownApiError } from "../../api/error-message";
import { useAuthStore } from "../../auth/auth.store";
import {
  applyContractTypeChange,
  confirmContractSettlementMode,
  executeContractBillRemainderCancellation,
  fetchContractDraftBody,
  fetchContractDraftOperationCapabilities,
  fetchContractDraftTransferCapabilities,
  listPublishedContractTemplates,
  listContractDocuments,
  previewContractTypeChange,
  transferContractDraft,
  type ContractBodyAction,
  type ContractBodyEditPlan,
  type ContractBodyUpdateContext,
  type ContractDraftChangedSection,
  type ContractDraftLifecycleAction,
  type ContractDraftPartyModel,
  type ContractDraftV2SubmissionIntent,
  type ContractGeneratedSubmissionDocument,
  type ContractBillRemainderCancellationOperationContext,
  type PublishedContractTemplateReadModel
} from "../../api/contract-workbench.api";

async function assertCurrentContractDraftOperationCapability(
  contractVersionId: string,
  expectedRevision: number,
  operation: string,
  deniedMessage: string
) {
  const operationCapabilities =
    await fetchContractDraftOperationCapabilities(contractVersionId);
  if (operationCapabilities.version.id !== contractVersionId) {
    throw new ContractDraftAuthorityRefreshRequiredError(
      "合同草稿能力响应版本不一致，请刷新后重试"
    );
  }
  if (operationCapabilities.version.draftRevision !== expectedRevision) {
    throw new ContractDraftAuthorityRefreshRequiredError(
      "合同草稿能力响应修订不一致，请刷新后重试"
    );
  }
  if (!operationCapabilities.draftOperationAvailableActions.includes(operation)) {
    throw new ContractDraftAuthorityRefreshRequiredError(deniedMessage);
  }
}

async function confirmContractSettlementModeWithCapability(
  contractVersionId: string,
  body: { expectedRevision: number; settlementMode: ContractSettlementMode }
) {
  await assertCurrentContractDraftOperationCapability(
    contractVersionId,
    body.expectedRevision,
    "confirm_contract_settlement_mode",
    "当前用户不能确认合同结算方式"
  );
  return confirmContractSettlementMode(contractVersionId, body);
}

async function previewContractTypeChangeWithCapability(
  contractVersionId: string,
  body: {
    targetBusinessTemplateVersionId: string;
    expectedRevision: number;
  }
) {
  await assertCurrentContractDraftOperationCapability(
    contractVersionId,
    body.expectedRevision,
    "preview_contract_type_change",
    "当前用户不能预览合同类型迁移"
  );
  return previewContractTypeChange(contractVersionId, body);
}

async function applyContractTypeChangeWithCapability(
  contractVersionId: string,
  body: {
    targetBusinessTemplateVersionId: string;
    expectedRevision: number;
  }
) {
  await assertCurrentContractDraftOperationCapability(
    contractVersionId,
    body.expectedRevision,
    "apply_contract_type_change",
    "当前用户不能执行合同类型迁移"
  );
  return applyContractTypeChange(contractVersionId, body);
}

async function transferContractDraftWithCapability(
  contractId: string,
  contractVersionId: string,
  toUserId: string
) {
  const capability = await fetchContractDraftTransferCapabilities(contractId);
  const matchesRequestedContract = capability.contractId === contractId;
  if (!matchesRequestedContract) {
    throw new ContractDraftAuthorityRefreshRequiredError(
      "合同草稿能力响应合同不一致，请刷新后重试"
    );
  }
  const matchesRequestedVersion =
    capability.contractVersionId === contractVersionId;
  if (!matchesRequestedVersion) {
    throw new ContractDraftAuthorityRefreshRequiredError(
      "合同草稿能力响应版本不一致，请刷新后重试"
    );
  }
  const operationAllowed = capability.availableActions.includes(
    "transfer_contract_draft"
  );
  if (!operationAllowed) {
    throw new ContractDraftAuthorityRefreshRequiredError(
      "当前用户不能转移合同草稿负责人"
    );
  }
  return transferContractDraft(contractId, {
    toUserId,
    expectedContractVersionId: contractVersionId
  });
}
import {
  fetchApprovalDelegationUserOptions,
  fetchContractCreateProjects
} from "../../api/core-flow-read.api";
import { businessDraftActionConfig } from "../../components/business-draft-action.config";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import {
  normalizePublishedContractTemplates
} from "../contract-templates/contract-template.config";
import { contractTypeLabel, contractVersionStatusLabel, resolveCurrentContractBusinessType } from "./contract-labels";
import { historicalTakeoverReturnTargetFromError } from "./contract-list.config";
import { centsTextToYuanText } from "../../lib/money";
import {
  contractApprovalRouteText,
  contractChangePolicyView,
  CONTRACT_NAME_DRAFT_KEY,
  normalizeWorkbenchChange
} from "./contract-change.state";
import ContractBasicSection from "./workbench/ContractBasicSection.vue";
import ContractAuthorizationSection from "./workbench/ContractAuthorizationSection.vue";
import ContractCounterpartySignedFilesPanel from "./workbench/ContractCounterpartySignedFilesPanel.vue";
import ContractBillFocusEditor, {
  type ContractBillRemainderCancellationExecutionResult,
  type ContractBillRemainderCancellationRequest
} from "./workbench/ContractBillFocusEditor.vue";
import ContractBillTransitionsSection from "./workbench/ContractBillTransitionsSection.vue";
import ContractBillsSection from "./workbench/ContractBillsSection.vue";
import ContractClausesSection from "./workbench/ContractClausesSection.vue";
import ContractDocumentCanvas from "./workbench/ContractDocumentCanvas.vue";
import ContractBodyEditor from "./workbench/ContractBodyEditor.vue";
import ContractWordEditor from "./workbench/ContractWordEditor.vue";
import ContractRichApprovalSubmitPanel from "./workbench/ContractRichApprovalSubmitPanel.vue";
import ContractDocumentsSection from "./workbench/ContractDocumentsSection.vue";
import {
  contractWorkbenchNavigationPrompt,
  contractWorkbenchShouldBlockUnload,
  createContractWorkbenchLeaveSave
} from "./workbench/contract-workbench-navigation.state";
import ContractOverviewSection from "./workbench/ContractOverviewSection.vue";
import ContractPartySection from "./workbench/ContractPartySection.vue";
import ContractPaymentTermsSection from "./workbench/ContractPaymentTermsSection.vue";
import ContractPricingSection from "./workbench/ContractPricingSection.vue";
import ContractProfessionalFieldsSection from "./workbench/ContractProfessionalFieldsSection.vue";
import ContractWorkbenchIssueList from "./workbench/ContractWorkbenchIssueList.vue";
import ContractTaxFactsSection from "./workbench/ContractTaxFactsSection.vue";
import ContractWorkbenchSectionNav from "./workbench/ContractWorkbenchSectionNav.vue";
import {
  createContractWorkbenchIssueLocator,
  type ContractReadinessLocation,
  type ContractWorkbenchReadinessIssue
} from "./workbench/contract-workbench-issue-location";
import {
  CONTRACT_WORKBENCH_SECTIONS,
  contractWorkbenchSectionAnchorId,
  isContractWorkbenchSectionId,
  selectActiveContractWorkbenchSection,
  type ContractWorkbenchSectionId,
  type ContractWorkbenchSectionObservation
} from "./workbench/contract-workbench-sections";
import {
  contractDraftPreviewFeedbackText,
  contractDraftSaveReceiptText,
  contractDraftSaveStatusText,
  createContractDraftManualSaveFeedback,
  shouldReloadContractAfterManualSave
} from "./workbench/contract-draft-save-status";
import type { ContractDocumentCanvasRecord } from "./workbench/contract-document-canvas";
import type { ContractBillCandidateRow } from "./workbench/contract-bill-grid";
import {
  mergeFocusedBillAggregate,
  type WorkbenchBill
} from "./workbench/contract-bill-editor";
import {
  ContractDraftAuthorityRefreshRequiredError,
  useContractDraft,
  type ContractDraftLifecycleCommandOutcome,
  type ContractDraftModel
} from "./workbench/use-contract-draft";

const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();
const submissionBusy = ref(false);
const submissionConfirmVisible = ref(false);
const submissionError = ref("");
const submissionMessage = ref("");
const submissionMessageTone = ref<"success" | "error">("success");
const selectedSubmissionDocumentId = ref("");
const submissionDocumentOptions = ref<Array<{ value: string; label: string }>>([]);
const settlementModeConfirming = ref(false);
const governanceMutationLocked = ref(false);
type BodyBlankReviewContext = {
  contractVersionId: string;
  draftRevision: number;
  documentContentRevision: number;
  layoutTemplateVersionId: string;
  sourceSha256: string;
  planJson: string;
  remaining: Array<{ positionId: string; number: number; labels: string[] }>;
};

const bodyBlankReviewRequest = ref<BodyBlankReviewContext | null>(null);
const bodyBlankReviewReceipt = ref<(BodyBlankReviewContext & { documentContentFingerprint: string }) | null>(null);
const bodyBlankReviewChecking = ref(false);
const bodyBlankReviewError = ref("");
const bodyBlankReviewVisible = computed({
  get: () => bodyBlankReviewRequest.value !== null,
  set: (visible: boolean) => { if (!visible && !bodyBlankReviewChecking.value) cancelBodyBlankReview(); }
});
const templateSwitchVisible = ref(false);
const templateSwitchRequest = ref<{
  contractVersionId: string;
  draftRevision: number;
  oldLayoutTemplateVersionId: string;
  savedLayoutTemplateVersionId: string | null | undefined;
  sourceSha256: unknown;
  bodyJson: string | undefined;
  requestedLayoutTemplateVersionId: string;
} | null>(null);
const focusedBillKey = ref("");
const temporaryBillValueCount = ref(0);
const mobileWorkbenchPane = ref<"document" | "data" | "progress">("data");
const billFocusEditorRef = ref<InstanceType<typeof ContractBillFocusEditor> | null>(null);

const draft = useContractDraft({
  replace: (to) => {
    void router.replace(to);
  },
  userId: () => authStore.user?.id,
  routePath: () => router.currentRoute.value.fullPath,
  sessionIdentity: () => authStore.user
});
const {
  aggregateModel,
  directPending,
  captureDirectReadContext,
  directSaveSuperseded,
  uploadDirectOriginal,
  model,
  authoritySnapshot,
  saveState,
  saveError,
  pendingSaveResult,
  online,
  checkingSaveResult,
  checkSaveResult,
  canLeaveDirectPending,
  persistDirectPendingBeforeLeave,
  conflict,
  dirty,
  isDirty,
  initializeDraft,
  load,
  clearAuthoritySnapshot,
  requireAuthorityRefresh,
  markDirty,
  setEditorInput,
  savedRevision,
  formalSaveCompleted,
  lastSavedAt,
  currentLeaseToken,
  pendingLocalRecovery,
  localRecoveryError,
  lifecycle,
  saveNow,
  queuePreviewForCurrentRevision,
  submitNow,
  pendingSubmissionResult,
  checkingSubmissionResult,
  checkSubmissionResult,
  takeOverLease,
  restoreLocalRecovery,
  discardLocalRecovery,
  retryConflictServerLoad,
  keepLocalAfterConflict,
  loadServerAfterConflict
} = draft;
// The receipt remains deeply readonly at the composable boundary. Existing
// presentation-only child props still describe the legacy mutable read model,
// so narrow only the view type here without cloning or creating a second state.
const workbench = computed<(ContractWorkbenchReadModel & { version: { originalSignedNumber?: string | null } }) | null>(() => {
  const receipt = authoritySnapshot.value?.workbench;
  return receipt ? (receipt as unknown as ContractWorkbenchReadModel) : null;
});
const lease = computed(() => authoritySnapshot.value?.lease ?? {
  kind: "available" as const,
  canTakeOver: false
});
const canEdit = computed(() => authoritySnapshot.value?.canWrite ?? false);

function failClosedForAuthorityRefresh(error: unknown): void {
  if (error instanceof ContractDraftAuthorityRefreshRequiredError) {
    requireAuthorityRefresh();
  }
}

const leaseTakeoverVisible = ref(false);
const leaseTakeoverBusy = ref(false);
const leaseTakeoverError = ref("");

const navigationConfirmVisible = ref(false);
const billFocusClosePending = ref(false);
const navigationFlushBusy = ref(false);
const navigationBypass = ref(false);
let resolvePendingNavigation: ((decision: boolean) => void) | null = null;

const wordEditor = ref<InstanceType<typeof ContractWordEditor> | null>(null);
const wordBodyDirty = ref(false);
const showLegacyBody = ref(false);
const switchingDocumentMode = ref(false);
let lastOnlineBodyRevision = 0;
const showsWordEditor = computed(() => {
  const current = authoritySnapshot.value?.workbench;
  if (!current || directPending.value) return false;
  const { version } = current;
  if (version.changeType === "change" || version.changeType === "supplement") {
    return version.status === "draft" || Boolean(version.draftData?.richBodyDocument);
  }
  if (version.versionNo !== 1 || version.draftData?.historicalTakeover === true) return false;
  return current.version.status === "draft" && current.version.numericProtocolVersion === 2 ||
    Boolean(current.version.draftData?.richBodyDocument);
});
const signingRelationship = computed(() =>
  (workbench.value?.version.draftData?.contractBasics as { relationship?: string } | undefined)?.relationship
);
const signingSubject = computed(() => authoritySnapshot.value?.workbench.version.signingSubjectType);
const richApprovalSupported = computed(() => signingRelationship.value === "inside" &&
  signingSubject.value !== "affiliate" && signingSubject.value !== "upward"
);
const richSubmissionGuidance = computed(() => {
  const subject = signingSubject.value;
  if (subject === "upward" || signingRelationship.value === "upward") {
    return "对上合同请在合同文档中选定版式，通过原版式文书核对我方公司甲方和施工企业乙方，再提交审批。";
  }
  if (subject === "affiliate" || signingRelationship.value === "outside") {
    return "施工企业对下合同请在合同文档中选定版式，通过原版式文书核对施工企业和签约对方，再提交审批。";
  }
  return "请先在业务信息中确认签约关系。";
});
watch(() => workbench.value?.version.id, (newVersionId, previousVersionId) => {
  if (newVersionId && newVersionId !== previousVersionId && !switchingDocumentMode.value) {
    showLegacyBody.value = false;
    lastOnlineBodyRevision = 0;
  }
});

async function toggleDocumentMode() {
  if (switchingDocumentMode.value) return;
  if (showLegacyBody.value) {
    showLegacyBody.value = false;
    return;
  }
  const current = workbench.value;
  if (!current) return;
  if (lastOnlineBodyRevision <= current.version.documentContentRevision) {
    showLegacyBody.value = true;
    return;
  }

  switchingDocumentMode.value = true;
  let refreshing = false;
  try {
    if (wordBodyDirty.value && await wordEditor.value?.saveBody() !== true) return;
    if (governanceMutationLocked.value || current.version.id !== workbench.value?.version.id) return;
    refreshing = true;
    const refreshed = await prepareGovernanceMutation();
    if (refreshed?.version.id === current.version.id) showLegacyBody.value = true;
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "原版式文书读取失败，请稍后重试。");
  } finally {
    if (refreshing) await completeGovernanceMutation(false);
    switchingDocumentMode.value = false;
  }
}

function recordSavedRichBody(document: { revision: number }) {
  lastOnlineBodyRevision = document.revision;
  bodyBlankReviewReceipt.value = null;
  selectedSubmissionDocumentId.value = "";
  submissionDocumentOptions.value = [];
}

async function persistCounterpartyScans(scans: ContractDraftAttachmentModel[]) {
  if (editorDisabled.value || writeLocked.value || !online.value) return false;
  aggregateModel.attachments = [
    ...aggregateModel.attachments.filter(attachment => attachment.slotKey !== "counterparty_signed"),
    ...scans
  ];
  markDirty("attachments");
  return saveNow();
}

const navigationState = computed(() => ({
  dirty: isDirty.value || wordBodyDirty.value,
  saveState: saveState.value,
  error: saveError.value
}));
const navigationPrompt = computed(() => billFocusClosePending.value
  ? {
      title: "返回合同",
      message: "请确认是否结束此次清单编辑。",
      actionLabel: "",
      canFlush: false,
      tone: "warning" as const
    }
  : directPending.value && pendingSaveResult.value
  ? {
      title: "已签合同保存结果待核对",
      message: saveError.value || "可保留本机输入，返回这份草稿后核对原请求。",
      actionLabel: "",
      canFlush: false,
      tone: "warning" as const
    }
  : contractWorkbenchNavigationPrompt(navigationState.value) ?? (temporaryBillValueCount.value ? {
      title: "离开合同工作台",
      message: "请确认是否结束此次清单编辑。",
      actionLabel: "",
      canFlush: false,
      tone: "warning" as const
    } : null));
const leaveSave = createContractWorkbenchLeaveSave({
  state: () => navigationState.value,
  flushBeforeLeave: async () => await saveNow() && (!wordBodyDirty.value || await wordEditor.value?.saveBody() === true)
});
const contractDraftAvailableActions = computed(
  () => authoritySnapshot.value?.availableActions ?? null
);
const contractDraftOperationAvailableActions = computed(
  () => authoritySnapshot.value?.draftOperationAvailableActions ?? []
);
const deletePristineDraftConfig =
  businessDraftActionConfig.delete_pristine_draft;
const abandonApplicationConfig =
  businessDraftActionConfig.abandon_application;
const deletePristineDraftVisible = ref(false);
const abandonApplicationVisible = ref(false);
const contractDraftLifecycleActionBusy = computed(
  () => lifecycle.state.value.busy
);
const deletePristineDraftError = computed(
  () => lifecycle.state.value.deleteError
);
const abandonApplicationError = computed(
  () => lifecycle.state.value.abandonError
);
let contractWorkbenchComponentAlive = true;
let contractBillRemainderOperationSequence = 0;
let activeContractBillRemainderOperationId = 0;

useUnsavedChangesGuard({
  isDirty: () =>
    !navigationBypass.value &&
    (contractWorkbenchShouldBlockUnload(navigationState.value) || temporaryBillValueCount.value > 0),
  confirmLeave: () => new Promise<boolean>((resolve) => {
    resolvePendingNavigation?.(false);
    resolvePendingNavigation = resolve;
    billFocusClosePending.value = false;
    navigationConfirmVisible.value = true;
  })
});

function cancelPendingNavigation() {
  billFocusClosePending.value = false;
  navigationConfirmVisible.value = false;
  navigationFlushBusy.value = false;
  const resolve = resolvePendingNavigation;
  resolvePendingNavigation = null;
  resolve?.(false);
}

function confirmPendingNavigation() {
  navigationConfirmVisible.value = false;
  const resolve = resolvePendingNavigation;
  resolvePendingNavigation = null;
  resolve?.(true);
}

function leaveWithDirectPending() {
  if (!persistDirectPendingBeforeLeave()) return;
  confirmPendingNavigation();
}

async function flushNavigationAndLeave() {
  if (navigationFlushBusy.value || !navigationPrompt.value?.canFlush) {
    return;
  }
  navigationFlushBusy.value = true;
  const saved = await leaveSave.flush();
  navigationFlushBusy.value = false;
  if (!saved) {
    return;
  }
  navigationConfirmVisible.value = false;
  const resolve = resolvePendingNavigation;
  resolvePendingNavigation = null;
  resolve?.(true);
}

const contractDraftActionSubject = computed(() => ({
  businessCode: workbench.value?.contract.code ?? workbench.value?.contract.temporaryCode ?? "—",
  name: workbench.value?.contract.name ?? "合同草稿",
  lastSavedAt: dirty.value ? "存在未保存修改" : "已保存至当前修订",
  impactScope: workbench.value?.lifecycleKind === "approval_draft"
    ? "结束申请；审批、文件及操作历史继续保留"
    : "结束当前纯净草稿；不影响正式合同"
}));

function contractDraftActionEnabled(key: string) {
  return !pendingSubmissionResult.value && Boolean(
    contractDraftAvailableActions.value?.some(
      (action) => action.key === key && action.enabled
    )
  );
}

function contractDraftActionRequiresComment(key: ContractDraftLifecycleAction) {
  return Boolean(
    contractDraftAvailableActions.value?.some(
      (action) =>
        action.key === key &&
        action.enabled &&
        action.requiresComment
    )
  );
}

function contractDraftActionRequiresPassword(key: ContractDraftLifecycleAction) {
  return Boolean(
    contractDraftAvailableActions.value?.some(
      (action) =>
        action.key === key &&
        action.enabled &&
        action.requiresPassword
    )
  );
}

function openDeletePristineDraft() {
  deletePristineDraftVisible.value = true;
}

function openAbandonApplication() {
  abandonApplicationVisible.value = true;
}

async function leaveCompletedContractDraftLifecycle() {
  navigationBypass.value = true;
  await router.push({ path: "/contracts", query: { view: "ended" } });
}

function hideInvalidContractDraftLifecycleCapability(
  status: ContractDraftLifecycleCommandOutcome["status"]
) {
  if (status === "capability_invalid") {
    clearAuthoritySnapshot();
    deletePristineDraftVisible.value = false;
    abandonApplicationVisible.value = false;
  }
}

async function confirmDeletePristineDraft(request: {
  reason: string;
  password: string;
}) {
  const outcome = await lifecycle.commands.deletePristineDraft(request);
  hideInvalidContractDraftLifecycleCapability(outcome.status);
  if (outcome.status !== "completed") return;
  deletePristineDraftVisible.value = false;
  await leaveCompletedContractDraftLifecycle();
}

async function confirmAbandonApplication(request: {
  reason: string;
  password: string;
}) {
  const outcome = await lifecycle.commands.abandonApplication(request);
  hideInvalidContractDraftLifecycleCapability(outcome.status);
  if (outcome.status !== "completed") return;
  abandonApplicationVisible.value = false;
  await leaveCompletedContractDraftLifecycle();
}

// Sections are presentational: they emit a patch instead of mutating the shared
// model directly. The page owns the (non-prop) composable model and applies it,
// then schedules autosave.
function applyPatch(
  patch: Partial<ContractDraftModel>,
  section: ContractDraftChangedSection = "draft"
) {
  if (editorDisabled.value) return;
  Object.assign(model, patch);
  markDirty(section);
}

function bodyBlankReviewContextCurrent(context: BodyBlankReviewContext) {
  return !editorDisabled.value && !isDirty.value && online.value && saveState.value !== "saving" &&
    !pendingSaveResult.value && !checkingSaveResult.value &&
    workbench.value?.contract.id === contractId.value && context.contractVersionId === workbench.value?.version.id &&
    context.draftRevision === savedRevision.value && context.layoutTemplateVersionId === workbench.value?.version.layoutTemplateVersionId &&
    context.layoutTemplateVersionId === model.layoutTemplateVersionId && context.planJson === JSON.stringify(model.extraDraftData.documentBody ?? null);
}
function requestBodyBlankReview(context: BodyBlankReviewContext) {
  if (bodyBlankReviewChecking.value || !bodyBlankReviewContextCurrent(context)) return;
  bodyBlankReviewError.value = "";
  bodyBlankReviewRequest.value = { ...context, remaining: context.remaining.map(entry => ({ ...entry, labels: [...entry.labels] })) };
}
function cancelBodyBlankReview() {
  if (bodyBlankReviewChecking.value) return;
  bodyBlankReviewRequest.value = null;
  bodyBlankReviewError.value = "";
}
const canConfirmBodyBlankReview = computed(() => Boolean(bodyBlankReviewRequest.value && !bodyBlankReviewChecking.value &&
  bodyBlankReviewContextCurrent(bodyBlankReviewRequest.value)));
async function confirmBodyBlankReview() {
  const request = bodyBlankReviewRequest.value;
  if (!request || !canConfirmBodyBlankReview.value) return;
  bodyBlankReviewChecking.value = true;
  bodyBlankReviewError.value = "";
  try {
    const current = await fetchContractDraftBody(request.contractVersionId);
    if (request !== bodyBlankReviewRequest.value || !bodyBlankReviewContextCurrent(request)) return;
    const remaining = current.blocks.flatMap((block, index) => block.editable && block.blankFields.length
      ? [{ positionId: block.id, number: index + 1, labels: block.blankFields }] : []);
    if (current.contractVersionId !== request.contractVersionId || current.draftRevision !== request.draftRevision ||
      current.documentContentRevision !== request.documentContentRevision || current.layoutTemplateVersionId !== request.layoutTemplateVersionId ||
      current.sourceSha256 !== request.sourceSha256 || JSON.stringify(remaining) !== JSON.stringify(request.remaining)) {
      throw new Error("正文保存版本已变化，请保留当前内容，重新读取后检查。");
    }
    // Temporary current-revision review only. Task12 consumes it before its new submission flow.
    const fingerprint = workbench.value?.version.documentContentFingerprint;
    if (!fingerprint) throw new Error("当前正文校验信息缺失，请重新读取后检查。");
    bodyBlankReviewReceipt.value = { ...request, documentContentFingerprint: fingerprint,
      remaining: request.remaining.map(entry => ({ ...entry, labels: [...entry.labels] })) };
    bodyBlankReviewRequest.value = null;
  } catch (cause) {
    if (request === bodyBlankReviewRequest.value) bodyBlankReviewError.value = formatUnknownApiError(cause, "正文空位检查失败，请保留当前内容后重试。");
  } finally { bodyBlankReviewChecking.value = false; }
}

function updateLayoutTemplateVersion(value: string | null) {
  if (editorDisabled.value || saveState.value === "saving" || pendingSaveResult.value || checkingSaveResult.value ||
    value === model.layoutTemplateVersionId) return;
  if (value && model.layoutTemplateVersionId && workbench.value) {
    const body = model.extraDraftData.documentBody;
    templateSwitchRequest.value = {
      contractVersionId: workbench.value.version.id, draftRevision: savedRevision.value,
      oldLayoutTemplateVersionId: model.layoutTemplateVersionId,
      savedLayoutTemplateVersionId: workbench.value.version.layoutTemplateVersionId,
      sourceSha256: body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).sourceSha256 : undefined,
      bodyJson: JSON.stringify(body), requestedLayoutTemplateVersionId: value
    };
    templateSwitchVisible.value = true;
    return;
  }
  const action = model.extraDraftData.documentBodyAction as Partial<ContractBodyAction> | undefined;
  if (value !== model.layoutTemplateVersionId && (action?.kind === "delete_saved_addition" || action?.kind === "regenerate")) {
    const extraDraftData = { ...model.extraDraftData };
    delete extraDraftData.documentBodyAction;
    applyPatch({ layoutTemplateVersionId: value, extraDraftData });
    return;
  }
  applyPatch({ layoutTemplateVersionId: value });
}

const canConfirmTemplateSwitch = computed(() => {
  const request = templateSwitchRequest.value, body = model.extraDraftData.documentBody;
  const sourceSha256 = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).sourceSha256 : undefined;
  return Boolean(request && !editorDisabled.value && saveState.value !== "saving" && !pendingSaveResult.value && !checkingSaveResult.value &&
    request.contractVersionId === workbench.value?.version.id && request.draftRevision === savedRevision.value &&
    request.draftRevision === workbench.value?.version.draftRevision &&
    request.oldLayoutTemplateVersionId === model.layoutTemplateVersionId &&
    request.savedLayoutTemplateVersionId === workbench.value?.version.layoutTemplateVersionId &&
    request.sourceSha256 === sourceSha256 && request.bodyJson === JSON.stringify(body));
});

function cancelTemplateSwitch() {
  templateSwitchVisible.value = false;
  templateSwitchRequest.value = null;
}

function confirmTemplateSwitch() {
  const request = templateSwitchRequest.value;
  if (!request || !canConfirmTemplateSwitch.value) return;
  const extraDraftData = { ...model.extraDraftData };
  delete extraDraftData.documentBody;
  extraDraftData.documentBodyAction = { kind: "regenerate", confirmOverwrite: true };
  applyPatch({ layoutTemplateVersionId: request.requestedLayoutTemplateVersionId, extraDraftData });
  cancelTemplateSwitch();
  void saveNow();
}

function updateBodyPlan(documentBody: ContractBodyEditPlan, command?: ContractBodyUpdateContext) {
  if (editorDisabled.value) return;
  const previousBody = model.extraDraftData.documentBody;
  const previous = previousBody && typeof previousBody === "object" && !Array.isArray(previousBody) ? previousBody as Record<string, unknown> : null;
  if (command && (
    command.contractVersionId !== workbench.value?.version.id || command.draftRevision !== savedRevision.value ||
    command.layoutTemplateVersionId !== workbench.value?.version.layoutTemplateVersionId || command.layoutTemplateVersionId !== model.layoutTemplateVersionId ||
    command.layoutTemplateVersionId !== documentBody.layoutTemplateVersionId || command.sourceSha256 !== documentBody.sourceSha256 ||
    ((command.action.kind === "delete_saved_addition" || previousBody !== undefined) &&
      (previous?.layoutTemplateVersionId !== command.layoutTemplateVersionId || previous?.sourceSha256 !== command.sourceSha256))
  )) return;
  const extraDraftData: Record<string, unknown> = { ...model.extraDraftData, documentBody };
  const action = extraDraftData.documentBodyAction as Partial<ContractBodyAction> | undefined;
  if (action?.kind === "delete_saved_addition" && (
    [documentBody.edits, documentBody.additions, documentBody.deletedPositionIds, documentBody.paragraphOrder].some(items => Array.isArray(items) && items.length > 0) ||
    documentBody.layoutTemplateVersionId !== model.layoutTemplateVersionId || previous?.layoutTemplateVersionId !== documentBody.layoutTemplateVersionId ||
    previous?.sourceSha256 !== documentBody.sourceSha256
  )) delete extraDraftData.documentBodyAction;
  if (action?.kind === "regenerate" && (JSON.stringify(previousBody) !== JSON.stringify(documentBody) ||
    documentBody.layoutTemplateVersionId !== model.layoutTemplateVersionId)) delete extraDraftData.documentBodyAction;
  if (command) extraDraftData.documentBodyAction = { ...command.action };
  applyPatch({ extraDraftData });
  if (command?.action.kind === "regenerate") void saveNow();
}

const EDITABLE_STATUSES = new Set(["draft", "approval_rejected"]);

const emptyReadiness: ContractReadinessResult = {
  ready: false,
  blockingMessages: [],
  warningMessages: []
};
const emptySettlementMode = {
  value: null,
  confirmationRequired: true,
  canConfirm: false
};

type StructuredReadiness = ContractReadinessResult & {
  blocking?: unknown;
  warnings?: unknown;
};

const SECTION_HINTS: Record<ContractWorkbenchSectionId, string> = {
  inspection: "先处理阻断项和提醒项",
  basic: "核对合同概览、名称和我方主体",
  parties: "维护合同相对方资料",
  professional: "填写模板专业字段",
  bill_tax: "统一维护计价、税务和清单",
  settlement_payment: "确认结算方式和付款约定",
  clauses: "维护合同条款",
  attachments: "核对正式文件、授权和附件要求",
  negotiation_documents: "合同文档管理",
  flow_history: "只读查看当前版本与流程入口"
};

const activeSection = ref<ContractWorkbenchSectionId>("inspection");
const issueLocationMessage = ref("");
const creating = ref(false);
const errorMessage = ref("");
const manualSaveMessage = ref("");
const sessionLastSavedAt = ref<Date | null>(null);
const sessionSavedRevision = ref(0);
const exactVersionError = ref("");
const historicalTakeoverRouteRequired = ref(false);
const historicalTakeoverReturnTarget = ref<{
  projectId: string;
  takeoverId: string;
} | null>(null);
const transferVisible = ref(false);
const transferUserId = ref("");
const transferUsers = ref<Array<{ id: string; name: string }>>([]);
const sectionObservations = new Map<
  ContractWorkbenchSectionId,
  ContractWorkbenchSectionObservation
>();
let sectionObserver: IntersectionObserver | null = null;

// Contract-type migration (existing loaded draft): preview -> confirm -> apply.
const migrationVisible = ref(false);
const migrationBusy = ref(false);
const migrationTargetTypeKey = ref("");
const migrationTargetTemplateVersionId = ref("");
const migrationPreview = ref<Record<string, unknown> | null>(null);

// Contract types come from published business templates, so adding a new type is
// a template-center operation. Projects come from backend contract.create scope.
const projectOptions = ref<Array<{ label: string; value: string }>>([]);
const projectOptionsLoaded = ref(false);
const contractTypeOptions = ref<Array<{ label: string; value: string }>>([]);
const amountLimitTypeOptions = [{ label: "有金额上限", value: "capped" }, { label: "无限额框架合同", value: "unlimited" }];
const relationshipOptions = [
  { value: "inside", label: "表内合同（我方公司与下游）" },
  { value: "outside", label: "表外合同（施工企业与下游）" },
  { value: "upward", label: "对上合同（我方公司与施工企业）" }
];
let workbenchLoadRequestId = 0;

const contractId = computed(() => {
  const value = route.params.contractId;
  return typeof value === "string" ? value : Array.isArray(value) ? value[0] : "";
});
const isNewDraft = computed(() => !contractId.value);
const currentDraftBusinessType = computed(() => resolveCurrentContractBusinessType({
  version: workbench.value?.version,
  parentType: workbench.value?.contract.contractTypeKey,
  contractBasics: model.extraDraftData.contractBasics
}));
const editable = computed(() => {
  const status = workbench.value?.version.status;
  return status ? EDITABLE_STATUSES.has(status) : false;
});
const writeLocked = computed(() =>
  pendingSaveResult.value || pendingSubmissionResult.value || !online.value ||
  governanceMutationLocked.value ||
  submissionBusy.value ||
  (editable.value && !canEdit.value)
);
const editorDisabled = computed(() => !editable.value || !canEdit.value || pendingSubmissionResult.value || governanceMutationLocked.value || submissionBusy.value);

watch(() => [contractId.value, workbench.value?.version.id, workbench.value?.version.layoutTemplateVersionId,
  workbench.value?.version.documentContentRevision, workbench.value?.version.documentContentFingerprint,
  savedRevision.value, model.layoutTemplateVersionId, isDirty.value, JSON.stringify(model.extraDraftData.documentBody ?? null)] as const, () => {
  const current = workbench.value;
  // Authority is temporarily absent during a fresh read; only actual changed
  // coordinates invalidate a review, not a no-op preflight reload.
  if (!current) return;
  const receipt = bodyBlankReviewReceipt.value;
  if (receipt && (contractId.value !== current.contract.id || receipt.contractVersionId !== current.version.id ||
    receipt.draftRevision !== current.version.draftRevision || receipt.documentContentRevision !== current.version.documentContentRevision ||
    receipt.documentContentFingerprint !== current.version.documentContentFingerprint || receipt.layoutTemplateVersionId !== current.version.layoutTemplateVersionId ||
    receipt.layoutTemplateVersionId !== model.layoutTemplateVersionId || isDirty.value ||
    receipt.planJson !== JSON.stringify(model.extraDraftData.documentBody ?? null))) {
    bodyBlankReviewReceipt.value = null;
    selectedSubmissionDocumentId.value = "";
    submissionDocumentOptions.value = [];
  }
  if (bodyBlankReviewRequest.value && !bodyBlankReviewContextCurrent(bodyBlankReviewRequest.value)) bodyBlankReviewRequest.value = null;
});

const leaseCanTakeOver = computed(() =>
  "canTakeOver" in lease.value && lease.value.canTakeOver
);
const leaseReadonlyMessage = computed(() => {
  if (authoritySnapshot.value?.refreshRequired) {
    return "服务端已更新草稿修订，当前能力回执已过期；请刷新后继续编辑。";
  }
  if (lease.value.kind === "lost") {
    if (lease.value.reason === "lease_expired") {
      return "编辑租约已超过有效期，未保存内容仍保留在本机；请刷新后重新取得租约。";
    }
    if (lease.value.reason === "lifecycle_result_unknown") {
      return "纯净草稿删除结果尚未确认，已冻结本地写入；请刷新并按服务端状态重新确认。";
    }
    if (lease.value.reason === "lifecycle_deletion_pending") {
      return "纯净草稿正在等待删除重试，已冻结本地写入；请按服务端状态重新确认。";
    }
    return "编辑租约已被其他页面接管，未保存内容仍保留在本机。";
  }
  if (lease.value.kind === "held_elsewhere") {
    return lease.value.holderDisplayName
      ? `草稿正由 ${lease.value.holderDisplayName} 编辑，本页面不会复用其租约。`
      : "草稿正由其他页面编辑，本页面不会静默复用或接管租约。";
  }
  return "当前页面尚未取得有效编辑租约。";
});
const governedWorkbench = computed(() =>
  workbench.value?.governance && workbench.value.version.signingSubjectType !== "draft_unconfirmed" ? workbench.value : null
);
const changePolicy = computed(() => contractChangePolicyView(workbench.value));
const isChangeVersion = computed(() => changePolicy.value.isChange);
const draftWorkbenchLayout = computed(() =>
  workbench.value?.version.status === "draft" &&
  workbench.value.version.numericProtocolVersion === 2 &&
  !isChangeVersion.value
);
const compactDraftHeader = computed(() => draftWorkbenchLayout.value && Boolean(workbench.value?.businessEntry?.definition));
const draftProjectLabel = computed(() => projectOptions.value.find(option => option.value === workbench.value?.contract.projectId)?.label);
const changeMeta = computed(() => normalizeWorkbenchChange(workbench.value));
const approvalRouteText = computed(() => {
  const change = changeMeta.value;
  if (change?.approvalRoute.length) return contractApprovalRouteText(change.approvalRoute);
  return change?.approvalRouteLabel ?? contractApprovalRouteText(change?.approvalRoute);
});

function moneyText(value: string | null | undefined) {
  return value == null ? "—" : `¥${centsTextToYuanText(value)}`;
}

const activeSectionLabel = computed(
  () =>
    CONTRACT_WORKBENCH_SECTIONS.find(
      (section) => section.id === activeSection.value
    )?.label ?? "资料检查"
);
const activeSectionHint = computed(() => SECTION_HINTS[activeSection.value]);
const attachmentSchemaStatus = computed(() => {
  const schema = workbench.value?.version.templateSnapshot.attachmentSchema ?? [];
  return schema.map((attachment) => ({
    ...attachment,
    attached: aggregateModel.attachments.some(
      (candidate) => candidate.slotKey === attachment.key
    )
  }));
});
const canvasDocuments = computed(
  () =>
    ((workbench.value?.documents ?? []) as unknown as ContractDocumentCanvasRecord[]).map(
      (document) => ({ ...document })
    )
);

function selectWorkbenchSection(id: ContractWorkbenchSectionId) {
  activeSection.value = id;
  issueLocationMessage.value = "";
  void scrollWorkbenchSection(id);
}

async function scrollWorkbenchSection(
  id: ContractWorkbenchSectionId
): Promise<boolean> {
  if (draftWorkbenchLayout.value) {
    mobileWorkbenchPane.value = id === "negotiation_documents" ? "document" : id === "flow_history" ? "progress" : "data";
  }
  await nextTick();
  const section = workbenchSectionElement(id);
  if (section instanceof HTMLDetailsElement) section.open = true;
  section?.scrollIntoView({ behavior: "smooth", block: "start" });
  return Boolean(section);
}

function workbenchSectionElement(id: ContractWorkbenchSectionId) {
  return document.getElementById(
    draftWorkbenchLayout.value && id === "negotiation_documents" ? "draft-workbench-files" : contractWorkbenchSectionAnchorId(id)
  );
}

async function focusWorkbenchField(
  location: ContractReadinessLocation
): Promise<boolean> {
  if (!location.fieldKey) return false;
  await nextTick();
  const sections = [workbenchSectionElement(location.sectionId)];
  if (compactDraftHeader.value && location.sectionId === "basic") {
    sections.push(document.getElementById("draft-workbench-basic-details"));
  }
  const hosts = sections.flatMap(section => [...(section?.querySelectorAll<HTMLElement>("[data-field-key], [data-field]") ?? [])])
    .filter(candidate => (candidate.dataset["fieldKey"] ?? candidate.dataset["field"]) === location.fieldKey);
  const focusTarget = hosts
    .flatMap((host) => host.matches("input, textarea, button, [tabindex]")
      ? [host]
      : [...host.querySelectorAll<HTMLElement>("input, textarea, button, [tabindex]")])
    .find((candidate) =>
      !candidate.hasAttribute("disabled") &&
      candidate.getAttribute("aria-disabled") !== "true"
    );
  if (!focusTarget) return false;
  focusTarget.closest("details")?.setAttribute("open", "");
  focusTarget.focus();
  focusTarget.scrollIntoView({ block: "center" });
  return document.activeElement === focusTarget ||
    Boolean(document.activeElement && focusTarget.contains(document.activeElement));
}

async function focusWorkbenchBillRow(
  location: ContractReadinessLocation
): Promise<boolean> {
  if (!location.billKey || !location.rowKey) return false;
  const bill = aggregateModel.bills.find(
    (candidate) => candidate.billKey === location.billKey
  );
  const row = bill?.rows.find(
    (candidate) =>
      candidate["rowKey"] === location.rowKey ||
      candidate["clientRowKey"] === location.rowKey
  );
  if (!bill || !row) return false;
  openBillFocus(location.billKey);
  await nextTick();
  const focused = (
    await billFocusEditorRef.value?.focusReadinessIssue(
      location.rowKey,
      location.fieldKey ?? "itemName"
    )
  ) ?? false;
  if (!focused) {
    closeBillFocus();
    await scrollWorkbenchSection("bill_tax");
  }
  return focused;
}

const issueLocator = createContractWorkbenchIssueLocator({
  activateSection: (id) => {
    activeSection.value = id;
    issueLocationMessage.value = "";
  },
  scrollSection: scrollWorkbenchSection,
  focusField: focusWorkbenchField,
  focusBillRow: focusWorkbenchBillRow
});

async function locateReadinessIssue(issue: ContractWorkbenchReadinessIssue) {
  const result = await issueLocator.locate(issue);
  issueLocationMessage.value = result.message;
}

function disconnectSectionObserver() {
  sectionObserver?.disconnect();
  sectionObserver = null;
  sectionObservations.clear();
}

async function connectSectionObserver() {
  disconnectSectionObserver();
  if (!workbench.value || focusedBillKey.value || typeof IntersectionObserver === "undefined") {
    return;
  }
  await nextTick();
  const targets = CONTRACT_WORKBENCH_SECTIONS.flatMap((section) => {
    const element = document.getElementById(contractWorkbenchSectionAnchorId(section.id));
    return element ? [{ section, element }] : [];
  });
  if (targets.length !== CONTRACT_WORKBENCH_SECTIONS.length) {
    return;
  }
  sectionObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset["sectionId"] ?? "";
        if (!isContractWorkbenchSectionId(id)) continue;
        sectionObservations.set(id, {
          id,
          isIntersecting: entry.isIntersecting,
          top: entry.boundingClientRect.top
        });
      }
      activeSection.value = selectActiveContractWorkbenchSection(
        [...sectionObservations.values()],
        activeSection.value
      );
    },
    {
      root: null,
      rootMargin: "-64px 0px -55% 0px",
      threshold: [0, 0.01, 0.5]
    }
  );
  for (const { element } of targets) {
    sectionObserver.observe(element);
  }
}

const billWorkbench = computed(() => {
  const current = workbench.value;
  if (!current) {
    return null;
  }
  const version = current.version as unknown as { amountLimitType?: unknown };
  return {
    ...current,
    bills: current.bills.map((bill) => ({
      ...bill,
      pricingNature: current.version.pricingNature,
      amountLimitType:
        version.amountLimitType === "unlimited" ? "unlimited" : "capped",
      taxMode: model.taxMode,
      defaultTaxRatePercent: model.defaultTaxRatePercent
    }))
  } as ContractWorkbenchReadModel;
});
const activeBillKey = computed(() => focusedBillKey.value ||
  (draftWorkbenchLayout.value ? billWorkbench.value?.bills[0]?.billKey : undefined));
const inlineBill = computed(() => draftWorkbenchLayout.value && !focusedBillKey.value && Boolean(activeBillKey.value));
const focusedBill = computed<WorkbenchBill | null>(() => {
  const base = (
    (billWorkbench.value?.bills ?? []) as unknown as WorkbenchBill[]
  ).find((bill) => bill.billKey === activeBillKey.value);
  if (!base) return null;
  const draftBill = aggregateModel.bills.find(
    (bill) => bill.billKey === base.billKey
  );
  if (!draftBill) return base;
  return mergeFocusedBillAggregate(base, draftBill);
});

function openBillFocus(billKey: string, openImport = false) {
  const exists = ((billWorkbench.value?.bills ?? []) as unknown as WorkbenchBill[]).some(
    (bill) => bill.billKey === billKey
  );
  if (!exists) return;
  if (draftWorkbenchLayout.value) mobileWorkbenchPane.value = "data";
  focusedBillKey.value = billKey;
  if (openImport) {
    void nextTick(() => billFocusEditorRef.value?.openImportPicker());
  }
}

function requestBillFocusClose() {
  if (!focusedBill.value) return;
  const inlineBillKey = draftWorkbenchLayout.value ? billWorkbench.value?.bills[0]?.billKey : undefined;
  if (temporaryBillValueCount.value && focusedBillKey.value !== inlineBillKey) {
    billFocusClosePending.value = true;
    navigationConfirmVisible.value = true;
    return;
  }
  closeBillFocus();
}

function confirmBillFocusClose() {
  billFocusClosePending.value = false;
  navigationConfirmVisible.value = false;
  closeBillFocus();
}

function closeBillFocus() {
  focusedBillKey.value = "";
}

function updateFocusedBillRows(rows: ContractBillCandidateRow[]) {
  if (editorDisabled.value || !activeBillKey.value) return;
  const bill = aggregateModel.bills.find(
    (candidate) => candidate.billKey === activeBillKey.value
  );
  if (!bill) return;
  bill.rows = rows.map((row, sortOrder) => ({
    clientRowKey: row.clientRowKey,
    ...(row.restoreRef ? { restoreRef: { ...row.restoreRef } } : {}),
    ...(row.restoreOriginalValues ? { restoreOriginalValues: JSON.parse(JSON.stringify(row.restoreOriginalValues)) as Record<string, unknown> } : {}),
    ...(row.rowKey ? { rowKey: row.rowKey } : {}),
    sortOrder,
    ...(row.itemCode ? { itemCode: row.itemCode } : {}),
    itemName: row.itemName,
    ...(row.specification ? { specification: row.specification } : {}),
    unit: row.unit,
    ...(row.quantity ? { quantity: row.quantity } : {}),
    unitPrice: row.unitPrice,
    ...(row.taxRatePercent ? { taxRatePercent: row.taxRatePercent } : {}),
    taxRateSource: row.taxRateSource,
    isProvisional: row.isProvisional,
    ...(row.settlementBasis ? { settlementBasis: row.settlementBasis } : {}),
    customData: { ...row.customData }
  }));
}

function updateParties(parties: ContractDraftPartyModel[]) {
  if (writeLocked.value) return;
  aggregateModel.parties = parties.map((party) => ({
    roleKey: party.roleKey,
    displayOrder: party.displayOrder,
    ...(party.businessPartyVersionId
      ? { businessPartyVersionId: party.businessPartyVersionId }
      : {}),
    snapshot: { ...party.snapshot }
  }));
}

const blockingMessages = computed(() => {
  const readiness = workbench.value?.readiness as StructuredReadiness | undefined;
  return readiness ? structuredMessages(readiness.blocking) || stringMessages(readiness.blockingMessages) : [];
});
const warningMessages = computed(() => {
  const readiness = workbench.value?.readiness as StructuredReadiness | undefined;
  return readiness ? structuredMessages(readiness.warnings) || stringMessages(readiness.warningMessages) : [];
});

const readinessGapTitle = computed(() => {
  if (!workbench.value) return "等待加载";
  if (blockingMessages.value.length) return `${blockingMessages.value.length} 项阻断`;
  if (warningMessages.value.length) return `${warningMessages.value.length} 项提醒`;
  return workbench.value.readiness.ready ? "已满足提交条件" : "保存后重新检查";
});

const readinessGapText = computed(
  () => blockingMessages.value[0] ?? warningMessages.value[0] ?? "右侧就绪检查会列出缺项"
);

const nextActionTitle = computed(() => {
  if (!workbench.value) return "等待加载";
  if (!editable.value) return "查看合同资料";
  if (blockingMessages.value.length) return "先补齐阻断项";
  return workbench.value.readiness.ready ? "生成合同文档" : "继续填写草稿";
});

const nextActionText = computed(() => {
  if (!editable.value) return "当前状态不可编辑";
  return `当前步骤：${activeSectionLabel.value}`;
});

// A contract director may transfer even when they cannot edit. The backend
// publishes that capability explicitly and the mutation rechecks it.
const canTransfer = computed(() =>
  contractDraftOperationAvailableActions.value.includes(
    "transfer_contract_draft"
  )
);
const transferUserOptions = computed(() =>
  transferUsers.value.map((user) => ({ label: user.name, value: user.id }))
);
const autosaveLabel = computed(() =>
  pendingSaveResult.value ? "保存结果待核对" : !online.value ? "离线，当前输入已保留" : contractDraftSaveStatusText({
    formalSaveCompleted: formalSaveCompleted.value,
    dirty: dirty.value,
    saveState: saveState.value
  })
);

const saveReceiptText = computed(() => {
  if (lastSavedAt.value === null) return "";
  return contractDraftSaveReceiptText({
    formalSaveCompleted: formalSaveCompleted.value,
    savedRevision: sessionSavedRevision.value,
    lastSavedAt: sessionLastSavedAt.value
  });
});

const manualSaveFeedback = createContractDraftManualSaveFeedback({
  setMessage: (message) => {
    manualSaveMessage.value = message;
  }
});

function clearManualSaveMessage() {
  manualSaveFeedback.clear();
}

function showManualSaveMessage(message: string) {
  manualSaveFeedback.show(message);
}

function clearSessionSaveReceipt() {
  sessionLastSavedAt.value = null;
  sessionSavedRevision.value = 0;
}

watch(lastSavedAt, (value) => {
  if (value !== null) {
    sessionLastSavedAt.value = value;
    sessionSavedRevision.value = savedRevision.value;
  }
}, { flush: "sync" });

watch([saveState, isDirty], ([state, draftDirty]) => {
  if (
    draftDirty ||
    state === "failed" ||
    state === "conflict" ||
    state === "readonly"
  ) {
    clearManualSaveMessage();
  }
});

onBeforeUnmount(() => {
  contractWorkbenchComponentAlive = false;
  workbenchLoadRequestId += 1;
  deletePristineDraftVisible.value = false;
  abandonApplicationVisible.value = false;
  clearManualSaveMessage();
  cancelPendingNavigation();
  disconnectSectionObserver();
});

const autosaveTone = computed(() => {
  switch (saveState.value) {
    case "saved":
      return "tone-success";
    case "failed":
    case "conflict":
    case "readonly":
      return "tone-danger";
    case "saving":
      return "tone-primary";
    default:
      return "tone-muted";
  }
});



async function loadContractTypeOptions() {
  if (isNewDraft.value) {
    contractTypeOptions.value = directPendingBusinessTypes;
    return;
  }
  try {
    const templates = normalizePublishedContractTemplates(
      await listPublishedContractTemplates()
    );
    const typeKeys = [
      ...new Set(
        templates
          .map((template) => String(template["contractTypeKey"] ?? "").trim())
          .filter(Boolean)
      )
    ];
    contractTypeOptions.value = typeKeys.map((typeKey) => ({
      label: contractTypeLabel(typeKey),
      value: typeKey
    }));
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "合同类型加载失败");
  }
}

async function loadProjectOptions() {
  try {
    const projects = await fetchContractCreateProjects();
    projectOptions.value = projects.map((project) => ({
      label: `${project.name}（${project.code}）`,
      value: project.id
    }));
    const selectedProjectId = initializeDraft.projectId.value || (typeof route.query.projectId === "string" ? route.query.projectId : "");
    const nextProjectId = projectOptions.value.some((option) => option.value === selectedProjectId)
      ? selectedProjectId
      : !selectedProjectId && projectOptions.value.length === 1
        ? projectOptions.value[0].value
        : "";
    initializeDraft.setProjectId(nextProjectId);
    if (selectedProjectId && !nextProjectId) errorMessage.value = "指定项目已停用或无权办理，请重新选择项目";

  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "项目加载失败");
    projectOptions.value = [];
  } finally {
    projectOptionsLoaded.value = true;
  }
}























function onAmountLimitTypeChange(value: "capped" | "unlimited") { initializeDraft.setAmountLimitType(value); }
function onProjectChange(value: string) { initializeDraft.setProjectId(value); }
function onContractTypeChange(value: string) { initializeDraft.setContractTypeKey(value); }

function firstTemplateVersionId(templates: PublishedContractTemplateReadModel[]): string {
  return templates[0]?.versionId ?? "";
}

// Existing loaded draft: changing the contract type opens a migration preview
// dialog; the change is applied only after the user confirms. Cancel reverts the
// selector to the current type (the select is bound to the read model, so simply
// closing the dialog restores the displayed value).
async function onExistingTypeChange(value: string) {
  const wb = workbench.value;
  if (writeLocked.value || !wb || value === wb.contract.contractTypeKey) {
    return;
  }

  migrationBusy.value = true;
  errorMessage.value = "";
  try {
    const templates = normalizePublishedContractTemplates(
      await listPublishedContractTemplates(value),
      value
    );
    const targetTemplateVersionId = firstTemplateVersionId(templates);
    if (!targetTemplateVersionId) {
      errorMessage.value = "目标合同类型暂无已发布模板，无法迁移。";
      return;
    }

    const preview = (await previewContractTypeChangeWithCapability(wb.version.id, {
      targetBusinessTemplateVersionId: targetTemplateVersionId,
      expectedRevision: wb.version.draftRevision
    })) as Record<string, unknown>;

    migrationTargetTypeKey.value = value;
    migrationTargetTemplateVersionId.value = targetTemplateVersionId;
    migrationPreview.value = preview;
    migrationVisible.value = true;
  } catch (error) {
    failClosedForAuthorityRefresh(error);
    errorMessage.value = formatUnknownApiError(error, "迁移预览失败");
  } finally {
    migrationBusy.value = false;
  }
}

function migrationDiffText(key: string): string {
  const preview = migrationPreview.value;
  const value = preview ? preview[key] : undefined;
  if (Array.isArray(value) && value.length > 0) {
    return value.map((item) => String(item)).join("、");
  }
  return "无";
}

function resetMigrationState() {
  migrationVisible.value = false;
  migrationTargetTypeKey.value = "";
  migrationTargetTemplateVersionId.value = "";
  migrationPreview.value = null;
}

function onCancelMigration() {
  resetMigrationState();
}

async function onConfirmMigration() {
  const wb = workbench.value;
  if (writeLocked.value || !wb || !migrationTargetTemplateVersionId.value) {
    return;
  }

  migrationBusy.value = true;
  errorMessage.value = "";
  try {
    await applyContractTypeChangeWithCapability(wb.version.id, {
      targetBusinessTemplateVersionId: migrationTargetTemplateVersionId.value,
      expectedRevision: wb.version.draftRevision
    });
    resetMigrationState();
    await loadExpectedWorkbench(contractId.value);
  } catch (error) {
    failClosedForAuthorityRefresh(error);
    errorMessage.value = formatUnknownApiError(error, "合同类型迁移失败");
  } finally {
    migrationBusy.value = false;
  }
}

async function onCreateDraft() {
  if (creating.value) return;
  if (!initializeDraft.canCreate.value) {
    errorMessage.value = "请选择项目和业务类型后起草合同";
    return;
  }
  creating.value = true;
  errorMessage.value = "";
  try {
    await initializeDraft.commit();
  } catch (error) {
    errorMessage.value = formatUnknownApiError(error, "创建草稿失败");
  } finally {
    creating.value = false;
  }
}

const directRegistrationConfirmVisible = ref(false);
const directRegistration = useDirectContractRegistration({
  actor: computed(() => authStore.user?.id),
  routeContract: computed(() => contractId.value ?? ""),
  routeVersion: computed(() => queryText(route.query.versionId).trim()),
  workbench: computed(() => (authoritySnapshot.value?.workbench as ContractDraftWorkbenchReadModel | undefined) ?? null),
  blocked: computed(() => Boolean(isDirty.value || pendingSaveResult.value || pendingLocalRecovery.value ||
    saveState.value === "saving" || authoritySnapshot.value?.refreshRequired)),
  online,
  completed: (id, versionId) => { void router.replace({ path: `/contracts/${encodeURIComponent(id)}`, query: { versionId } }); }
});
watch([directRegistration.confirmationKey, () => authStore.user?.id, () => route.fullPath],
  () => { directRegistrationConfirmVisible.value = false; }, { flush: "sync" });
function confirmDirectRegistration() {
  directRegistrationConfirmVisible.value = false;
  void directRegistration.confirm();
}

const directSourceEditable = computed(() => directPending.value === "incomplete" || directPending.value === "complete");
const directOwned = computed(() => workbench.value?.contract.ownerUserId === authStore.user?.id);
const directReadOnlyMessage = computed(() => {
  if (pendingLocalRecovery.value) return localRecoveryError.value || "服务端资料已更新，本机输入仍保留，请联系合同部核对。";
  if (pendingSaveResult.value || !directSourceEditable.value || canEdit.value) return "";
  if (!directOwned.value) return "当前账号可查看合同资料，草稿由经办人编辑。";
  return "当前为只读，请刷新编辑状态。若其他页面仍在编辑，请关闭后稍候重试。";
});
const directUpwardSubjects = computed(() => {
  const receipt = authoritySnapshot.value?.workbench;
  return receipt ? upwardSubjectOptions(receipt) : null;
});
const directSavedFileIds = computed(() => authoritySnapshot.value?.workbench.attachments.map(item => item.fileId) ?? []);

function canMutateDirectDraft() {
  return Boolean(directPending.value && canEdit.value && online.value && !pendingSaveResult.value && saveState.value !== "saving" && !directRegistration.locked.value);
}
function patchDirectDraft(patch: Partial<ContractDraftModel>) {
  if (!canMutateDirectDraft()) return;
  Object.assign(model, patch);
  markDirty("draft");
}
function setDirectPaymentTerms(terms: ContractDraftPaymentTermsModel | null) {
  if (!canMutateDirectDraft()) return;
  aggregateModel.paymentTerms = terms;
  markDirty("payment_terms");
}
function setDirectParties(parties: ContractDraftPartyModel[], marker: PendingSigningMarker, companyEntityId?: string) {
  if (!canMutateDirectDraft()) return;
  aggregateModel.parties = parties;
  patchDirectDraft({ ...(companyEntityId !== undefined ? { companyEntityId } : {}), extraDraftData: { ...model.extraDraftData, directSigningInput: marker } });
  markDirty("parties");
}
function setDirectAttachments(attachments: ContractDraftAttachmentModel[]) {
  if (!canMutateDirectDraft()) return;
  aggregateModel.attachments = attachments;
  markDirty("attachments");
}

async function onSave() {
  if (
    writeLocked.value ||
    !contractDraftOperationAvailableActions.value.includes(
      "save_contract_draft"
    )
  ) return;
  clearManualSaveMessage();
  errorMessage.value = "";
  const wasFormallySaved = formalSaveCompleted.value;
  let saved = false;
  try {
    saved = await saveNow();
  } catch (error) {
    errorMessage.value = formatUnknownApiError(
      error,
      "合同草稿未保存成功，已保留当前内容，请重试。"
    );
    return;
  }
  if (!saved) {
    errorMessage.value = saveError.value || "合同草稿未保存成功，已保留当前内容，请重试。";
    return;
  }
  let refreshedAuthorityAfterSave = false;
  if (authoritySnapshot.value?.refreshRequired) {
    try {
      await loadExpectedWorkbench(contractId.value);
      refreshedAuthorityAfterSave = true;
    } catch (error) {
      errorMessage.value = `合同内容已保存，但工作台刷新失败：${formatUnknownApiError(
        error,
        "请刷新页面后继续编辑"
      )}`;
      return;
    }
  }
  showManualSaveMessage(
    contractDraftPreviewFeedbackText({
      savedRevision: savedRevision.value,
      previewState: "saved"
    })
  );
  await nextTick();
  try {
    const queued = await queuePreviewForCurrentRevision();
    if (!queued) {
      throw new Error("当前保存修订尚未收敛");
    }
    showManualSaveMessage(
      contractDraftPreviewFeedbackText({
        savedRevision: savedRevision.value,
        previewState: "queueing"
      })
    );
  } catch {
    showManualSaveMessage(
      contractDraftPreviewFeedbackText({
        savedRevision: savedRevision.value,
        previewState: "failed"
      })
    );
  }
  if (
    !refreshedAuthorityAfterSave &&
    shouldReloadContractAfterManualSave({
      wasFormalSaveCompleted: wasFormallySaved,
      formalSaveCompleted: formalSaveCompleted.value,
      contractId: contractId.value
    })
  ) {
    try {
      await loadExpectedWorkbench(contractId.value);
    } catch (error) {
      errorMessage.value = `合同内容已保存，但正式编号读取失败：${formatUnknownApiError(
        error,
        "请刷新页面重试"
      )}`;
    }
  }
}

async function onConfirmSettlementMode(mode: ContractSettlementMode) {
  if (settlementModeConfirming.value || governanceMutationLocked.value) return;
  settlementModeConfirming.value = true;
  errorMessage.value = "";
  const current = await prepareGovernanceMutation();
  if (!current) {
    settlementModeConfirming.value = false;
    return;
  }
  try {
    await confirmContractSettlementModeWithCapability(current.version.id, {
      expectedRevision: current.version.draftRevision,
      settlementMode: mode
    });
    await completeGovernanceMutation(true);
    showManualSaveMessage("结算方式已由合同部主管确认并保存。");
  } catch (error) {
    failClosedForAuthorityRefresh(error);
    await completeGovernanceMutation(false);
    errorMessage.value = formatUnknownApiError(
      error,
      "确认合同结算方式失败，请稍后重试。"
    );
  } finally {
    settlementModeConfirming.value = false;
  }
}

async function prepareGovernanceMutation() {
  const id = contractId.value;
  if (!id || governanceMutationLocked.value) return null;
  governanceMutationLocked.value = true;
  const saved = await saveNow();
  if (!saved) {
    submissionMessageTone.value = "error";
    submissionMessage.value = `${saveError.value || "草稿保存失败"}；已保留当前内容，本次文件操作未执行。`;
    governanceMutationLocked.value = false;
    return null;
  }
  try {
    await loadExpectedWorkbench(id);
    return workbench.value;
  } catch (error) {
    governanceMutationLocked.value = false;
    throw error;
  }
}

function contractBillRemainderContextCurrent(
  context: ContractBillRemainderCancellationOperationContext
) {
  const currentBill = focusedBill.value;
  return contractBillRemainderRouteCurrent(context) &&
    context.routeGeneration === workbenchLoadRequestId &&
    workbench.value?.contract.id === context.contractId &&
    workbench.value.version.id === context.versionId &&
    currentBill?.id === context.billId &&
    currentBill.billKey === context.billKey &&
    currentBill.rows.some((row) => row.rowKey === context.rowKey) &&
    currentLeaseToken() === context.leaseToken;
}

function contractBillRemainderRouteCurrent(
  context: ContractBillRemainderCancellationOperationContext
) {
  return contractWorkbenchComponentAlive &&
    context.operationId === activeContractBillRemainderOperationId &&
    authStore.user?.id === context.ownerScope &&
    contractId.value === context.contractId &&
    queryText(route.query.versionId).trim() === context.versionId;
}

function executeFocusedBillRemainderCancellation(
  request: ContractBillRemainderCancellationRequest
): Promise<ContractBillRemainderCancellationExecutionResult> {
  let context: ContractBillRemainderCancellationOperationContext | null = null;
  let operationId = 0;
  return executeContractBillRemainderCancellation({
      capture: () => {
        if (governanceMutationLocked.value) {
          throw new Error("另一项合同治理操作正在进行，请稍后重试");
        }
        const ownerScope = authStore.user?.id?.trim() ?? "";
        const leaseToken = currentLeaseToken();
        const currentVersionId = workbench.value?.version.id ?? "";
        if (!ownerScope || !leaseToken || !currentVersionId) {
          throw new Error("当前页面未取得有效编辑租约，本次取消未执行");
        }
        operationId = ++contractBillRemainderOperationSequence;
        context = {
          ownerScope,
          routeGeneration: workbenchLoadRequestId,
          operationId,
          contractId: contractId.value,
          versionId: currentVersionId,
          billId: request.billId,
          billKey: request.billKey,
          rowKey: request.rowKey,
          leaseToken,
          reason: request.reason
        };
        activeContractBillRemainderOperationId = operationId;
        governanceMutationLocked.value = true;
        errorMessage.value = "";
        return context;
      },
      flush: async () => {
        try {
          const saved = await saveNow();
          return {
            saved,
            ...(saved ? { expectedDraftRevision: savedRevision.value } : {}),
            ...(!saved && saveError.value ? { error: saveError.value } : {})
          };
        } catch (error) {
          return {
            saved: false,
            error: formatUnknownApiError(error, "合同草稿未保存成功")
          };
        }
      },
      isCurrent: contractBillRemainderContextCurrent
    })
    .then(async (
      result
    ): Promise<ContractBillRemainderCancellationExecutionResult> => {
    const operationContext = context;
    if (!operationContext) {
      throw new Error("当前合同页面已变化，本次取消已停止");
    }
    if (result.status === "completed") {
      if (contractBillRemainderRouteCurrent(operationContext)) {
        try {
          await loadExpectedWorkbench(operationContext.contractId);
        } catch (reloadError) {
          return {
            status: "submitted_refresh_failed",
            message:
              "操作已提交，但工作台刷新失败；请手动刷新核对，不要重复提交。" +
              (reloadError instanceof Error && reloadError.message.trim()
                ? `（${reloadError.message}）`
                : "")
          };
        }
        if (contractBillRemainderRouteCurrent(operationContext)) {
          showManualSaveMessage("未实施余量已按历史完成量收敛，工作台已重新读取。");
        }
      }
      return { status: "completed" };
    }
    if (result.status === "not_started" || result.status === "stale") {
      throw new Error("当前合同页面已变化，本次取消已停止");
    }
    if (result.status === "save_failed") throw result.error;

    const code = contractBillRemainderErrorCode(result.error);
    if (
      contractBillRemainderRouteCurrent(operationContext) &&
      (
        result.resultUnknown ||
        code === "CONTRACT_BILL_REMAINDER_PREFLIGHT_MISMATCH"
      )
    ) {
      try {
        await loadExpectedWorkbench(operationContext.contractId);
      } catch (reloadError) {
        if (result.resultUnknown) {
          throw new Error(
            `取消结果未知，且服务端重新读取失败：${
              reloadError instanceof Error ? reloadError.message : "请手动刷新核对"
            }`
          );
        }
      }
    }
    throw result.error;
  })
    .finally(() => {
      if (
        operationId > 0 &&
        activeContractBillRemainderOperationId === operationId
      ) {
        activeContractBillRemainderOperationId = 0;
        governanceMutationLocked.value = false;
      }
    });
}

function contractBillRemainderErrorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error
    ? String(error.code)
    : "";
}

async function completeGovernanceMutation(reload: boolean) {
  try {
    if (reload && contractId.value) await loadExpectedWorkbench(contractId.value);
  } finally {
    governanceMutationLocked.value = false;
  }
}

function matchingSubmissionDocuments(current: ContractWorkbenchReadModel, sourceSha256: string, documents: ContractGeneratedSubmissionDocument[]) {
  return documents.filter(document => document.contractVersionId === current.version.id && document.status === "success" &&
    document.sourceRevision === current.version.draftRevision && document.layoutTemplateVersionId === current.version.layoutTemplateVersionId &&
    document.documentContentRevision === current.version.documentContentRevision && document.documentContentFingerprint === current.version.documentContentFingerprint &&
    document.inputSnapshot?.layoutSourceMapping?.sourceSha256 === sourceSha256 && document.docxFileId && document.pdfFileId && document.docxFileId !== document.pdfFileId);
}

async function requestSubmission() {
  if (pendingSubmissionResult.value) return;
  if (
    !contractDraftOperationAvailableActions.value.includes(
      "submit_contract_draft"
    )
  ) return;
  submissionError.value = "";
  submissionMessage.value = "";
  selectedSubmissionDocumentId.value = "";
  submissionDocumentOptions.value = [];
  const current = workbench.value;
  if (current?.version.numericProtocolVersion !== 2) return;
  const receipt = bodyBlankReviewReceipt.value;
  if (!receipt || isDirty.value) {
    submissionMessageTone.value = "error";
    submissionMessage.value = "请先检查当前保存版本的正文空位；确认后可继续，未填写空位不必强行补齐。";
    return;
  }
  try {
    const matching = matchingSubmissionDocuments(current, receipt.sourceSha256, await listContractDocuments(current.version.id));
    if (receipt !== bodyBlankReviewReceipt.value || current.version.id !== workbench.value?.version.id) return;
    submissionDocumentOptions.value = matching.map((document, index) => ({ value: document.id, label: `第${index + 1}份当前Word/PDF` }));
    if (matching.length === 1) selectedSubmissionDocumentId.value = matching[0].id;
  } catch (cause) {
    submissionMessageTone.value = "error";
    submissionMessage.value = formatUnknownApiError(cause, "当前生成文件读取失败，请保留草稿后重试。");
    return;
  }
  submissionConfirmVisible.value = true;
}

watch(submissionConfirmVisible, visible => {
  if (!visible) { selectedSubmissionDocumentId.value = ""; submissionDocumentOptions.value = []; }
});

function requestLeaseTakeover() {
  if (
    !contractDraftOperationAvailableActions.value.includes(
      "take_over_contract_draft_edit_lease"
    )
  ) return;
  leaseTakeoverError.value = "";
  leaseTakeoverVisible.value = true;
}

async function confirmLeaseTakeover(values: { password: string }) {
  if (
    leaseTakeoverBusy.value ||
    !contractDraftOperationAvailableActions.value.includes(
      "take_over_contract_draft_edit_lease"
    )
  ) return;
  leaseTakeoverBusy.value = true;
  leaseTakeoverError.value = "";
  try {
    const takenOver = await takeOverLease(values.password);
    if (!takenOver) {
      throw new Error("当前草稿不允许接管，请刷新后确认租约状态。");
    }
    leaseTakeoverVisible.value = false;
  } catch (error) {
    leaseTakeoverError.value = formatUnknownApiError(
      error,
      "编辑租约接管失败，请稍后重试。"
    );
  } finally {
    leaseTakeoverBusy.value = false;
  }
}

function restorePendingLocalRecovery() {
  if (pendingSubmissionResult.value || submissionBusy.value || governanceMutationLocked.value) return;
  if (restoreLocalRecovery()) {
    manualSaveMessage.value = "已恢复本机副本；请核对服务端新修订后手动保存。";
  }
}

async function confirmSubmission() {
  if (submissionBusy.value || governanceMutationLocked.value) return;
  submissionBusy.value = true;
  submissionError.value = "";
  submissionMessage.value = "";
  const reviewedBody = bodyBlankReviewReceipt.value;
  const selectedDocumentId = selectedSubmissionDocumentId.value;
  try {
    const latest = await prepareGovernanceMutation();
    if (!latest) throw new Error("草稿保存失败，本次未提交审批。");
    if (latest.version.numericProtocolVersion !== 2) throw new Error("旧版草稿提交已停止，请联系合同部核对原记录");
    const body = await fetchContractDraftBody(latest.version.id);
    const remaining = body.blocks.flatMap((block, index) => block.editable && block.blankFields.length
      ? [{ positionId: block.id, number: index + 1, labels: block.blankFields }] : []);
    if (!reviewedBody || reviewedBody.contractVersionId !== latest.version.id || reviewedBody.draftRevision !== latest.version.draftRevision ||
      reviewedBody.documentContentFingerprint !== latest.version.documentContentFingerprint ||
      reviewedBody.documentContentRevision !== latest.version.documentContentRevision || body.documentContentRevision !== reviewedBody.documentContentRevision ||
      body.contractVersionId !== reviewedBody.contractVersionId || body.draftRevision !== reviewedBody.draftRevision ||
      body.layoutTemplateVersionId !== reviewedBody.layoutTemplateVersionId || latest.version.layoutTemplateVersionId !== reviewedBody.layoutTemplateVersionId ||
      body.sourceSha256 !== reviewedBody.sourceSha256 || JSON.stringify(remaining) !== JSON.stringify(reviewedBody.remaining) ||
      JSON.stringify(model.extraDraftData.documentBody ?? null) !== reviewedBody.planJson || !latest.version.documentContentFingerprint) {
      throw new Error("请在合同正文检查当前保存版本的空位；确认后可继续，未填写空位不必强行补齐。");
    }
    const documents = await listContractDocuments(latest.version.id);
    const selected = matchingSubmissionDocuments(latest, body.sourceSha256, documents).find(document => document.id === selectedDocumentId);
    if (!selected) throw new Error("请先核对并选择当前正文的Word和PDF生成记录，再提交审批。");
    const intent: ContractDraftV2SubmissionIntent = { expectedRevision: latest.version.draftRevision, submissionProtocolVersion: 2,
      documentContentRevision: body.documentContentRevision, documentContentFingerprint: latest.version.documentContentFingerprint,
      generatedDocumentId: selected.id, sourceSha256: body.sourceSha256, blanksReviewed: true };
    const submitted = await submitNow(intent);
    if (!submitted) {
      throw new Error("合同草稿未能以当前修订提交，请核对保存状态和编辑租约。");
    }
    submissionConfirmVisible.value = false;
    submissionMessageTone.value = "success";
    submissionMessage.value =
      `合同 ${submitted.formalCode} 已提交审批。`;
    navigationBypass.value = true;
    await router.push(`/contracts/${latest.contract.id}`);
  } catch (error) {
    if (pendingSubmissionResult.value) {
      submissionConfirmVisible.value = false;
      submissionError.value = "";
      return;
    }
    failClosedForAuthorityRefresh(error);
    submissionError.value = formatUnknownApiError(
      error,
      "合同提交失败，已保留当前草稿，请按提示处理后重试。"
    );
  } finally {
    submissionBusy.value = false;
    governanceMutationLocked.value = false;
  }
}

async function submitRichApproval(counterpartySignedFileIds: string[]) {
  const current = workbench.value;
  const body = wordEditor.value?.body;
  if (!current || !body?.pdfFileId || wordBodyDirty.value || isDirty.value) {
    throw new Error("请保存合同资料和正文后再提交审批");
  }
  governanceMutationLocked.value = true;
  let submitted: Awaited<ReturnType<typeof submitNow>>;
  try {
    submitted = await submitNow({
      bodySource: "rich_html_pdf",
      submissionProtocolVersion: 2,
      expectedRevision: savedRevision.value,
      documentContentRevision: body.revision,
      documentContentFingerprint: body.contentSha256,
      counterpartySignedFileIds
    });
  } finally {
    governanceMutationLocked.value = false;
  }
  if (!submitted) throw new Error("合同草稿未能提交，请核对保存状态和编辑权");
  submissionMessageTone.value = "success";
  submissionMessage.value = `合同 ${submitted.formalCode} 已提交审批，系统将提醒待办审批人。`;
  navigationBypass.value = true;
  await router.push(`/contracts/${current.contract.id}`);
}

async function checkSubmissionOutcome() {
  const routeId = contractId.value;
  const result = await checkSubmissionResult();
  if (!result || routeId !== contractId.value) return;
  navigationBypass.value = true;
  await router.push(`/contracts/${routeId}`);
}

async function reloadCurrent() {
  if (contractId.value) {
    await loadExpectedWorkbench(contractId.value);
  }
}

async function onKeepLocal() {
  await keepLocalAfterConflict();
}

async function onRetryConflictServer() {
  await retryConflictServerLoad();
}

async function onLoadServer() {
  await loadServerAfterConflict();
}

async function onConfirmTransfer() {
  const target = transferUserId.value.trim();
  const id = contractId.value;
  const versionId = workbench.value?.version.id;
  if (writeLocked.value || !target || !id || !versionId) {
    return;
  }
  try {
    await transferContractDraftWithCapability(id, versionId, target);
    transferVisible.value = false;
    transferUserId.value = "";
    await loadExpectedWorkbench(id);
  } catch (error) {
    failClosedForAuthorityRefresh(error);
    errorMessage.value = formatUnknownApiError(error, "转移失败");
  }
}

async function loadExisting() {
  const loadContext = {
    contractId: contractId.value,
    versionId: queryText(route.query.versionId).trim(),
    actor: authStore.user?.id,
    requestId: workbenchLoadRequestId + 1
  };
  if (!loadContext.contractId) {
    return;
  }
  try {
    exactVersionError.value = "";
    historicalTakeoverRouteRequired.value = false;
    historicalTakeoverReturnTarget.value = null;
    await loadExpectedWorkbench(loadContext.contractId);
    if (contractWorkbenchLoadContextCurrent(loadContext) && workbench.value && !directPending.value) {
      void loadContractTypeOptions();
      void fetchApprovalDelegationUserOptions().then((users) => {
        if (contractWorkbenchLoadContextCurrent(loadContext)) transferUsers.value = users;
      }).catch(() => {
        if (contractWorkbenchLoadContextCurrent(loadContext)) transferUsers.value = [];
      });
    }
  } catch (error) {
    if (!contractWorkbenchLoadContextCurrent(loadContext)) return;
    const code = error && typeof error === "object" && "code" in error
      ? String(error.code)
      : "";
    const message = formatUnknownApiError(error, "");
    if (
      code === "HISTORICAL_TAKEOVER_WORKBENCH_REQUIRED" ||
      message.includes("历史接管草稿必须在历史接管工作台办理")
    ) {
      historicalTakeoverRouteRequired.value = true;
      historicalTakeoverReturnTarget.value =
        historicalTakeoverReturnTargetFromError(error);
      exactVersionError.value =
        "这是一份历史合同接管记录，不能按新签合同办理。请返回历史合同接管工作台继续处理。";
      clearAuthoritySnapshot();
      errorMessage.value = "";
      return;
    }
    if (
      error instanceof Error &&
      message.includes("响应版本与请求版本不一致")
    ) {
      exactVersionError.value =
        "工作台返回的合同版本与刚创建的变更草稿不一致，已停止加载并保留原页面。";
      clearAuthoritySnapshot();
    }
    errorMessage.value = formatUnknownApiError(error, "工作台加载失败");
  }
}

function contractWorkbenchLoadContextCurrent(context: {
  contractId: string;
  versionId: string;
  actor: string | undefined;
  requestId: number;
}) {
  return contractWorkbenchComponentAlive && workbenchLoadRequestId === context.requestId && authStore.user?.id === context.actor && contractId.value === context.contractId &&
    queryText(route.query.versionId).trim() === context.versionId;
}

async function loadExpectedWorkbench(id: string) {
  const requestId = ++workbenchLoadRequestId;
  const expectedVersionId = queryText(route.query.versionId).trim();
  clearAuthoritySnapshot();
  deletePristineDraftVisible.value = false;
  abandonApplicationVisible.value = false;
  if (!expectedVersionId) {
    throw new Error("工作台缺少合同版本编号，已停止读取最新草稿");
  }
  await load(expectedVersionId, id);
  if (requestId !== workbenchLoadRequestId || id !== contractId.value) return;
  const snapshot = authoritySnapshot.value;
  if (
    !snapshot ||
    snapshot.contractId !== id ||
    snapshot.contractVersionId !== expectedVersionId
  ) {
    exactVersionError.value =
      "工作台返回的合同版本与刚创建的变更草稿不一致，已停止加载并保留原页面。";
    clearAuthoritySnapshot();
    throw new Error(exactVersionError.value);
  }
}

function returnToContractDetail() {
  void router.push(`/contracts/${contractId.value}`);
}

function returnToHistoricalTakeover() {
  const target = historicalTakeoverReturnTarget.value;
  void router.push(target
    ? {
        path: "/历史合同接管",
        query: { projectId: target.projectId, takeoverId: target.takeoverId }
      }
    : "/历史合同接管");
}

onMounted(() => {
  void loadProjectOptions();
  if (isNewDraft.value) void loadContractTypeOptions();
  initializeDraft.setPreciseDraft(true);
  void loadExisting();
});

// A route replacement can change both coordinates together.
watch([contractId, () => route.query.versionId, () => authStore.user?.id], ([id, , actor], [previousId]) => {
  clearManualSaveMessage();
  clearSessionSaveReceipt();
  transferUsers.value = [];
  if (id !== previousId) {
    focusedBillKey.value = "";
    mobileWorkbenchPane.value = "data";
  }
  workbenchLoadRequestId += 1;
  clearAuthoritySnapshot();
  exactVersionError.value = "";
  historicalTakeoverRouteRequired.value = false;
  historicalTakeoverReturnTarget.value = null;
  if (id && actor) void loadExisting();
});
watch(
  [() => workbench.value?.version.id, focusedBillKey],
  () => {
    void connectSectionObserver();
  },
  { flush: "post" }
);

watch(
  () => [route.query.contractType, route.query.templateVersionId],
  (next, previous) => {
    if (!isNewDraft.value || (next[0] === previous?.[0] && next[1] === previous?.[1])) {
      return;
    }
    initializeDraft.setPreciseDraft(true);
  }
);

function queryText(value: unknown): string {
  return typeof value === "string" ? value : Array.isArray(value) ? String(value[0] ?? "") : "";
}

function structuredMessages(value: unknown) {
  if (!Array.isArray(value)) return null;
  const messages = value.flatMap((item) => {
    const record = item !== null && typeof item === "object" ? (item as Record<string, unknown>) : {};
    return typeof record["message"] === "string" ? [record["message"]] : [];
  });
  return messages.length ? messages : null;
}

function stringMessages(value: unknown) {
  return Array.isArray(value)
    ? value.filter((message): message is string => typeof message === "string")
    : [];
}


</script>

<style scoped>
.workbench-page {
  width: 100%;
  min-width: 0;
  color: var(--jg-text-strong);
}

.document-governance-flow,
.submission-section,
.submission-section > div {
  display: grid;
  gap: var(--jg-space-md);
}

.submission-section {
  padding-top: var(--jg-space-lg);
  border-top: var(--jg-border-width-base) solid var(--jg-border);
}

.submission-section > div {
  gap: var(--jg-space-xs);
}

.submission-section span {
  color: var(--jg-text-muted);
  font-size: var(--jg-font-meta);
}

/* Draft-creation panel ------------------------------------------------------*/
.create-panel {
  display: grid;
  gap: var(--jg-space-lg);
  max-width: var(--jg-layout-workbench-create-max-width);
  padding: var(--jg-space-xl);
  background: var(--jg-bg-panel);
  border: 1px solid var(--jg-border);
  border-radius: var(--jg-radius-sm);
}

.create-panel h1 {
  margin: 0;
  font-size: var(--jg-font-size-page-title);
  font-weight: var(--jg-font-weight-bold);
}

.create-panel--new {
  margin-inline: auto;
  padding: var(--jg-space-lg) 0;
  background: transparent;
  border: 0;
}

.create-hint {
  margin: 0;
  color: var(--jg-text-muted);
  font-size: 12px;
}

.create-hint.warning {
  color: var(--jg-warning);
  font-weight: 600;
}

.create-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: var(--jg-space-lg);
}

.scenario-alert,
.recommendation-panel {
  max-width: var(--jg-layout-workbench-recommendation-max-width);
}

.alert-action-row,
.recommendation-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
}

.recommendation-panel {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  background: var(--jg-bg-muted);
  border: var(--jg-border-width-base) solid var(--jg-border);
  border-radius: var(--jg-radius-sm);
}

.recommendation-head span,
.recommendation-choice small {
  color: var(--jg-text-muted);
  font-size: var(--jg-font-meta);
}

.recommendation-list {
  display: grid;
  gap: var(--jg-space-sm);
}

.recommendation-choice {
  display: grid;
  gap: var(--jg-space-xs);
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-bg-panel);
  border: var(--jg-border-width-base) solid var(--jg-border);
}

.recommendation-copy {
  display: inline-grid;
  gap: var(--jg-space-xs);
  margin-left: var(--jg-space-xs);
  vertical-align: top;
}

.recommendation-choice.selected {
  border-left: var(--jg-border-width-accent) solid var(--jg-primary);
}

.direct-fallback-entry {
  display: flex;
  justify-content: flex-end;
}

@container jg-page (max-width: 840px) {
  .alert-action-row,
  .recommendation-head {
    align-items: flex-start;
    flex-direction: column;
  }
}

.template-choice {
  display: grid;
  gap: var(--jg-space-sm);
}

.create-actions {
  display: flex;
  gap: var(--jg-space-sm);
}

/* Shell ---------------------------------------------------------------------*/
.workbench-shell {
  display: grid;
  gap: 0;
  min-width: 0;
}

.status-bar {
  position: sticky;
  top: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--jg-space-lg);
  min-height: 56px;
  padding: 0 20px;
  background: var(--jg-bg-panel);
  border: 1px solid var(--jg-border);
  border-radius: var(--jg-radius-sm);
}

.status-left {
  display: flex;
  align-items: baseline;
  flex: 1 1 260px;
  flex-wrap: wrap;
  gap: 12px;
  min-width: 0;
}

.contract-title {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.contract-code {
  color: var(--jg-text-muted);
  font-size: 12px;
}

.status-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 12px;
  min-width: 0;
}

.autosave-status {
  font-size: 12px;
  font-weight: 600;
}

.save-feedback {
  display: grid;
  justify-items: end;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.save-receipt,
.manual-save-message,
.save-error {
  color: var(--jg-text-muted);
  font-size: var(--jg-font-meta);
  line-height: 1.3;
}

.manual-save-message {
  color: var(--jg-success);
  font-weight: 600;
}

.save-error {
  color: var(--jg-color-danger);
}

.tone-success {
  color: var(--jg-success);
}

.tone-danger {
  color: var(--jg-danger);
}

.tone-primary {
  color: var(--jg-brand);
}

.tone-muted {
  color: var(--jg-text-muted);
}

.workbench-summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--jg-space-md);
  margin-top: var(--jg-space-md);
}

.contract-draft-lifecycle-actions {
  display: grid;
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-md);
}

.contract-draft-lifecycle-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.contract-draft-lifecycle-subject {
  display: grid;
  gap: var(--jg-space-sm);
  margin: 0;
}

.contract-draft-lifecycle-subject div {
  display: grid;
  grid-template-columns: minmax(96px, auto) minmax(0, 1fr);
  gap: var(--jg-space-md);
}

.contract-draft-lifecycle-subject dt {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
}

.contract-draft-lifecycle-subject dd {
  min-width: 0;
  margin: 0;
  color: var(--jg-color-text-primary);
  overflow-wrap: anywhere;
}

.change-workbench-banner {
  margin: var(--jg-space-md) 0;
}

.change-banner-content,
.change-banner-content > div {
  display: grid;
  gap: var(--jg-space-sm);
}

.change-banner-content > div:first-child {
  grid-template-columns: auto minmax(0, 1fr);
  align-items: baseline;
}

.change-banner-metrics {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.change-banner-metrics span {
  padding: var(--jg-space-sm);
  border-radius: var(--jg-radius-sm);
  background: var(--jg-bg-panel);
  font-weight: 600;
}

.summary-item {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  padding: var(--jg-space-md);
  background: var(--jg-bg-panel);
  border: 1px solid var(--jg-border);
  border-radius: var(--jg-radius-sm);
}

.summary-label,
.summary-item small {
  color: var(--jg-text-muted);
  font-size: var(--jg-font-meta);
}

.summary-item strong {
  min-width: 0;
  overflow: hidden;
  color: var(--jg-text-strong);
  font-size: var(--jg-font-body);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.shell-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-lg);
  margin-top: var(--jg-space-lg);
}

.mobile-pane-switch {
  display: flex;
}

.shell-body > .mobile-pane-hidden {
  display: none;
}

.bill-focus-slot {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  margin-top: var(--jg-space-lg);
  padding: var(--jg-space-lg);
  background: var(--jg-bg-panel);
  border: 1px solid var(--jg-border);
  border-radius: var(--jg-radius-sm);
}

.leave-confirm {
  display: grid;
  gap: var(--jg-space-lg);
}

.temporary-values-note {
  margin: 0;
  color: var(--jg-text-muted);
}

.leave-confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
}

.document-mode-toggle { justify-self: start; }

.document-canvas-slot,
.business-sidebar,
.business-editor,
.workbench-sections,
.workbench-section-card {
  display: grid;
  align-content: start;
  gap: var(--jg-space-md);
  min-width: 0;
}

.business-sidebar {
  align-self: start;
}

.document-canvas-slot,
.business-sidebar {
  max-height: calc(
    100dvh - var(--jg-layout-header-height) - 56px - (2 * var(--jg-space-section))
  );
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}

.business-editor {
  background: var(--jg-bg-panel);
  border: 1px solid var(--jg-border);
  border-radius: var(--jg-radius-sm);
  overflow: hidden;
}

.business-editor-head {
  padding: var(--jg-space-lg) var(--jg-space-lg) 0;
}

.business-editor-head h2,
.business-editor-head p {
  margin: 0;
}

.business-editor-head h2 {
  color: var(--jg-text-strong);
  font-size: var(--jg-font-section-title);
}

.business-editor-head p {
  margin-top: var(--jg-space-xs);
  color: var(--jg-text-muted);
  font-size: var(--jg-font-meta);
}

.workbench-sections {
  padding: 0 var(--jg-space-lg) var(--jg-space-lg);
}

.workbench-section-card {
  scroll-margin-top: calc(var(--jg-layout-header-height) + var(--jg-space-lg));
  padding: var(--jg-space-lg) 0;
  border-top: var(--jg-border-width-base) solid var(--jg-border);
}

.workbench-section-card:first-child {
  border-top: 0;
}

.pricing-sections {
  gap: var(--jg-space-section);
}

.attachment-schema,
.flow-history {
  display: grid;
  gap: var(--jg-space-md);
}

.attachment-schema h2,
.flow-history h2 {
  margin: 0;
  color: var(--jg-text-strong);
  font-size: var(--jg-font-section-title);
}

.attachment-schema-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  background: var(--jg-bg-muted);
  border-radius: var(--jg-radius-sm);
}

.attachment-schema-row > div {
  display: grid;
  gap: var(--jg-space-xs);
}

.attachment-schema-row small,
.section-empty,
.flow-history-facts dt {
  color: var(--jg-text-muted);
  font-size: var(--jg-font-meta);
}

.section-empty {
  margin: 0;
}

.flow-history-facts {
  display: grid;
  gap: var(--jg-space-sm);
  margin: 0;
}

.flow-history-facts > div {
  display: grid;
  grid-template-columns: minmax(96px, auto) minmax(0, 1fr);
  gap: var(--jg-space-md);
}

.flow-history-facts dd {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
}

.readonly-banner {
  margin: 0;
  padding: 10px 12px;
  color: #9f4f06;
  background: #fff8ef;
  border-radius: 3px;
  font-size: 12px;
  font-weight: 600;
}

/* Migration control + preview ----------------------------------------------*/
.migration-control {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  background: var(--jg-bg-muted);
  border: 1px solid var(--jg-border);
  border-radius: var(--jg-radius-sm);
}

.migration-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--jg-text-main);
}

.migration-hint {
  color: var(--jg-text-muted);
  font-size: 12px;
}

.migration-preview {
  display: grid;
  gap: 12px;
}

.migration-diff {
  display: grid;
  gap: 8px;
  margin: 0;
  padding-left: 18px;
  font-size: 13px;
  color: var(--jg-text-main);
}

/* Conflict + transfer -------------------------------------------------------*/
.conflict-body {
  display: grid;
  gap: var(--jg-space-lg);
}

.conflict-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.field {
  display: grid;
  gap: 8px;
}

.field-label {
  color: var(--jg-text-muted);
  font-size: 12px;
  font-weight: 600;
}

.error-text {
  margin: 0;
  color: var(--jg-danger);
  font-size: 12px;
  font-weight: 600;
}

/* Responsive collapse by the real workbench content width -----------------*/
@container jg-page (max-width: 1080px) {
  .shell-body {
    grid-template-columns: 1fr;
  }

  .workbench-summary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .change-banner-metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

}

@container jg-page (max-width: 840px) {
  .mobile-pane-switch {
    position: sticky;
    top: calc(var(--jg-layout-header-height) + var(--jg-space-xs));
    z-index: 4;
    display: flex;
    grid-column: 1 / -1;
    justify-content: center;
    padding: var(--jg-space-sm);
    background: var(--jg-bg-panel);
    border: var(--jg-border-width-base) solid var(--jg-border);
    border-radius: var(--jg-radius-sm);
  }

  .mobile-pane-hidden {
    display: none;
  }

  .document-canvas-slot,
  .business-sidebar {
    max-height: none;
    overflow-y: visible;
    scrollbar-gutter: auto;
  }
}

@container jg-page (max-width: 620px) {
  .status-bar {
    position: static;
    align-items: flex-start;
    flex-direction: column;
    justify-content: flex-start;
    gap: var(--jg-space-md);
    padding: var(--jg-space-md);
  }

  .status-left,
  .status-right {
    width: 100%;
  }

  .status-left {
    flex: 0 1 auto;
  }

  .status-right {
    justify-content: flex-start;
  }

  .save-feedback {
    justify-items: start;
  }

  .workbench-summary {
    grid-template-columns: 1fr;
  }
}

.draft-workbench-layout {
  display: flex;
  flex-direction: column;
  gap: var(--jg-space-md);
  max-width: var(--jg-layout-workbench-create-max-width);
  margin-inline: auto;
}

.draft-workbench-layout .status-bar {
  display: contents;
}

.draft-workbench-layout .status-left {
  flex: none;
  margin-block-start: var(--jg-space-sm);
}

.draft-workbench-layout .contract-title {
  font-size: var(--jg-font-size-page-title);
  white-space: normal;
  overflow-wrap: anywhere;
}

.draft-workbench-layout .status-right {
  position: sticky;
  inset-block-end: 0;
  z-index: 5;
  order: 1;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  padding: var(--jg-space-sm) var(--jg-space-md);
  background: var(--jg-bg-panel);
  border-block-start: var(--jg-border-width-base) solid var(--jg-border);
  padding-block-end: max(var(--jg-space-sm), env(safe-area-inset-bottom));
}

.draft-workbench-layout .save-feedback {
  flex: 1 1 150px;
  justify-items: start;
  overflow-wrap: anywhere;
}

.draft-workbench-layout .shell-body {
  margin-top: 0;
}

.draft-workbench-layout .mobile-pane-switch {
  position: static;
  justify-content: flex-start;
  padding: 0;
  border: 0;
  border-block-end: var(--jg-border-width-base) solid var(--jg-border);
  border-radius: 0;
}

.draft-workbench-layout .mobile-pane-switch :deep(.t-radio-button) {
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  color: var(--jg-text-muted);
}

.draft-workbench-layout .mobile-pane-switch :deep(.t-radio-button::after) {
  display: none;
}

.draft-workbench-layout .mobile-pane-switch :deep(.t-radio-button.t-is-checked) {
  border-block-end: 2px solid currentColor;
  color: var(--jg-text-strong);
  font-weight: var(--jg-font-weight-semibold);
}

.draft-workbench-layout .document-canvas-slot,
.draft-workbench-layout .business-sidebar {
  max-height: none;
  overflow: visible;
  scrollbar-gutter: auto;
}

.draft-workbench-layout .business-editor {
  border: 0;
  overflow: visible;
}

.draft-workbench-layout .business-editor-head {
  display: none;
}

.draft-workbench-layout .workbench-sections {
  padding: 0;
}

.draft-workbench-layout .workbench-sections > .flow-history,
.draft-workbench-layout .progress-pane .workbench-sections > :not(.flow-history, .inspection-section),
.draft-workbench-layout .progress-pane .business-sidebar > nav {
  display: none;
}

.draft-workbench-layout .progress-pane .workbench-sections > .flow-history {
  display: grid;
}

.draft-workbench-layout :deep(.bill-focus-editor > .focus-summary) {
  position: static;
}

.draft-workbench-layout .workbench-section-card,
#draft-workbench-files {
  scroll-margin-block-end: 110px;
}


.draft-workbench-layout .business-sidebar > :deep(.section-navigation) {
  order: 1;
  position: static;
  display: flex;
  border: 0;
  padding-inline: 0;
}

.draft-workbench-layout .business-sidebar > :deep(.section-navigation .section-link) {
  flex: 0 0 auto;
}

.draft-workbench-layout .workbench-sections {
  gap: 0;
}

.draft-workbench-layout .basic-section {
  order: -3;
  border: 0;
  padding-block: 0 var(--jg-space-xl);
}

#draft-workbench-bill {
  order: -2;
  margin-block-end: var(--jg-space-lg);
}

.progress-pane #draft-workbench-bill,
.bill-focus-pane .mobile-pane-switch,
.bill-focus-pane .workbench-section-card,
.bill-focus-pane .business-sidebar > :deep(.section-navigation) {
  display: none;
}

.empty-bill-title {
  margin: 0 0 var(--jg-space-sm);
  font-size: var(--jg-font-size-section-title);
}

.draft-workbench-layout details.workbench-section-card {
  display: block;
  padding: 0;
  border-block-start: var(--jg-border-width-base) solid var(--jg-border);
}

.draft-workbench-layout details.workbench-section-card > summary {
  padding-block: var(--jg-space-md);
  cursor: pointer;
  color: var(--jg-text-strong);
  font-size: var(--jg-font-size-body);
}

.draft-workbench-layout details[open].workbench-section-card > :not(summary) {
  margin-block-end: var(--jg-space-md);
}

#draft-workbench-basic-details {
  display: grid;
  gap: var(--jg-space-lg);
}

@container jg-page (max-width: 620px) {
  .draft-workbench-layout .status-right {
    box-sizing: border-box;
    justify-content: flex-start;
    gap: var(--jg-space-xs);
  }

  .draft-workbench-layout .save-feedback {
    flex-basis: 100%;
  }
}
</style>
