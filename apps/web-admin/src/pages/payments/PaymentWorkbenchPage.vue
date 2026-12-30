<template>
  <section class="payment-workbench-page jg-responsive-flow">
    <JgPageHeader
      :title="editingPayment ? '编辑付款申请' : '新建付款申请'"
    >
      <template #actions>
        <JgBusinessRecordLink
          v-if="canOpenPaymentPlans"
          :to="paymentPlanEntryLocation"
          appearance="button-primary"
          size="medium"
          label="打包报批：项目资金计划"
        />
        <t-button
          v-if="canOpenPaymentWorkbench"
          variant="outline"
          @click="requestBackToLedger"
        >
          返回付款工作台
        </t-button>
      </template>
    </JgPageHeader>

    <BusinessFeedback
      v-if="!canCreatePayment"
      state="info"
      title="当前岗位无需新建付款申请"
      description="当前岗位仅支持查阅与审批付款，无需在此新建付款申请；请返回付款工作台查看办理进度。"
      :action-label="canOpenPaymentWorkbench ? '返回付款工作台' : (canOpenPaymentLedger ? '前往合同付款台账' : undefined)"
      @action="requestBackToLedger"
    />

    <template v-else>
    <nav class="payment-workbench-nav" aria-label="付款申请分区">
      <a href="#create-payment-title">付款依据</a>
      <a href="#payment-request-fields">申请信息</a>
      <a href="#payment-request-review">核对申请</a>
    </nav>

    <JgFormDraftListPanel
      ref="draftListPanelRef"
      form-key="payment_request"
      title="我的付款申请草稿"
      :active-draft-id="formDraft.draftId.value"
      @resume="handleResumeDraft"
    />

    <BusinessFeedback
      v-if="message"
      :state="messageState"
      :title="messageTitle"
      :description="message"
      :action-label="messageState === 'error' && messageErrorSource === 'projects' ? '重新读取项目' : undefined"
      @action="loadProjects"
    />

    <BusinessFeedback
      v-if="loadingProjects && !projects.length"
      state="loading"
      title="正在读取付款业务来源"
      description="系统正在按当前账号的项目权限加载合同，请稍候。"
    />

    <section
      class="create-panel jg-surface-panel"
      aria-labelledby="create-payment-title"
    >
      <header class="section-heading">
        <div>
          <h2 id="create-payment-title">
            {{ editingPayment ? `编辑付款申请草稿（${editingPayment.code}）` : "付款依据与申请信息" }}
          </h2>
          <p>
            {{
              editingPayment
                ? "可修改项目、合同、付款来源、结算依据、金额与说明；可先保存草稿，核对无误后再提交审批。"
                : "带 * 的字段为必填项；提交失败不会清空已录入内容。"
            }}
          </p>
        </div>
        <t-tag variant="outline">
          金额单位：元
        </t-tag>
      </header>

      <JgFormDraftBar
        class="payment-draft-bar"
        :draft="formDraft"
        @saved="refreshDraftListPanel"
        @overwritten="refreshDraftListPanel"
      />

      <t-alert
        v-if="draftRecheckWarnings.length"
        class="payment-draft-recheck-alert"
        theme="warning"
        title="草稿恢复复检提醒"
        :message="draftRecheckWarnings.join('；')"
      />

      <div class="create-grid">
        <label class="create-field">
          <span>项目 <b aria-hidden="true">*</b></span>
          <t-select
            v-model="createForm.projectId"
            filterable
            placeholder="请选择项目（可输入编号或名称搜索）"
            :options="projectSelectOptions"
            :loading="loadingProjects"
            :disabled="loadingProjects || loadingContracts || projectSelectOptions.length === 0"
            @change="loadPaymentContracts"
          />

        </label>

        <label class="create-field">
          <span>合同 <b aria-hidden="true">*</b></span>
          <t-select
            v-model="createForm.contractOptionValue"
            filterable
            :placeholder="contractSelectPlaceholder"
            :options="contractSelectOptions"
            :loading="loadingContracts"
            :disabled="loadingContracts || contractSelectOptions.length === 0"
            @change="clearContractSelectionState"
          />
          <small>{{ selectedContractHint }}</small>
        </label>

        <label class="create-field">
          <span>付款来源 <b aria-hidden="true">*</b></span>
          <t-select
            v-model="createForm.sourceType"
            placeholder="请先选择合同"
            :options="paymentSourceSelectOptions"
            :disabled="!selectedContract || availablePaymentSourceOptions.length === 0"
            @change="clearSourceState"
          />
          <small>{{ paymentSourceHint }}</small>
        </label>

        <t-alert
          v-if="showNoPayableContractsNotice"
          class="no-payable-contracts-alert"
          theme="info"
          :title="noPayableContractsTitle"
          :message="noPayableContractsMessage"
        >
          <template #operation>
            <t-button
              size="small"
              variant="outline"
              @click="goToTemporaryContractAdvances"
            >
              前往待补合同暂付款
            </t-button>
          </template>
        </t-alert>

        <div
          v-if="selectedContract && selectedContractTypeBadges"
          class="contract-payment-mode-strip"
          data-testid="payment-contract-mode-strip"
          aria-label="当前合同付款口径摘要"
        >
          <div class="contract-payment-mode-strip__head">
            <span class="contract-payment-mode-strip__label">当前合同付款口径</span>
            <strong class="contract-payment-mode-strip__category">
              {{ selectedContractTypeBadges.categoryLabel }}
            </strong>
            <JgStatusTag
              v-if="selectedContractTypeBadges.settlementBadge"
              :label="selectedContractTypeBadges.settlementBadge.label"
              :tone="selectedContractTypeBadges.settlementBadge.tone"
              size="small"
            />
            <span class="contract-payment-mode-strip__facts">
              合同金额 {{ selectedContractAmountText }} · 相对方 {{ selectedContract.counterparty || "—" }}
            </span>
          </div>
          <p class="contract-payment-mode-strip__summary">
            {{ selectedContractAllowedMethodsSummary }}
          </p>
        </div>

        <label
          v-if="createForm.sourceType === 'settlement'"
          class="create-field create-field--wide"
        >
          <span>结算单 <b aria-hidden="true">*</b></span>
          <t-select
            v-model="createForm.settlementOptionValue"
            placeholder="请选择已生效或部分付款结算"
            :options="settlementSelectOptions"
            :disabled="settlementSelectOptions.length === 0"
          />
          <small>{{ selectedSettlementHint }}</small>
        </label>

        <t-alert
          v-if="showSettlementBlockedGuidance"
          class="settlement-blocked-alert"
          theme="warning"
          :title="settlementBlockedTitle"
          :message="settlementBlockedMessage"
          data-testid="payment-settlement-blocked-alert"
        >
          <template
            v-if="showSettlementBlockedActions"
            #operation
          >
            <t-space size="small" break-line>
              <t-button
                v-if="!isAffiliateContractFact && canOpenSignedSettlementRegistration"
                size="small"
                variant="outline"
                data-testid="payment-go-settlement-register-btn"
                @click="goToSignedSettlementRegistration"
              >
                前往结算工作台登记结算
              </t-button>
              <t-button
                v-else-if="isAffiliateContractFact && canOpenAffiliateSettlementRegistration"
                size="small"
                variant="outline"
                data-testid="payment-go-project-workbench-btn"
                @click="goToSignedSettlementRegistration"
              >
                前往项目工作台登记表外结算
              </t-button>
              <t-button
                v-if="canViewSelectedContractDetail"
                size="small"
                variant="outline"
                data-testid="payment-view-contract-detail-btn"
                @click="goToSelectedContractDetail"
              >
                查看合同详情
              </t-button>
            </t-space>
          </template>
        </t-alert>

        <t-alert
          v-if="isAffiliatePayment"
          class="affiliate-payment-alert"
          theme="warning"
          title="施工企业付款需求审批单（表外合同）"
          message="施工企业直接付款需求（由施工企业对外支付，非我方出纳出款）。审批通过后不进入我方出纳付款队列，请由项目财务在项目工作台登记施工企业实际付款。"
        />

        <div
          v-if="isAffiliateContractFact && createForm.sourceType === 'affiliate_settlement_fact'"
          class="signed-settlement-basis"
          aria-label="表外合同结算付款依据"
        >
          <p v-if="affiliatePreviewBusy">
            正在读取表外合同已确认结算与可付余额…
          </p>
          <t-alert
            v-else-if="affiliatePreviewError"
            theme="error"
            :message="affiliatePreviewError"
          />
          <template v-else-if="affiliatePaymentPreview">
            <strong>
              表外合同：{{ affiliatePaymentPreview.externalContractReference }} · 签约施工企业：{{ affiliatePaymentPreview.affiliateNameSnapshot }}
            </strong>
            <span>
              累计已确认结算 {{ formatCents(affiliatePaymentPreview.totalConfirmedSettledCents) }}
              <template v-if="hasPositiveCents(affiliatePaymentPreview.confirmedSignedRetentionWithheldCents)">
                · 扣留质保金 {{ formatCents(affiliatePaymentPreview.confirmedSignedRetentionWithheldCents ?? '0') }}
              </template>
              · 已实付 {{ formatCents(affiliatePaymentPreview.actualPaidCents) }}
              <template v-if="hasPositiveCents(affiliatePaymentPreview.proxyPaidCents)">
                · 已代付 {{ formatCents(affiliatePaymentPreview.proxyPaidCents) }}
              </template>
              · 在途及已批待付占用 {{ formatCents(affiliatePaymentPreview.outstandingPaymentRequestCents) }}
              · 当前可申请 {{ formatCents(affiliatePaymentPreview.remainingSettlementPayableCents) }}
            </span>
            <t-radio-group
              v-if="affiliatePaymentPreview.settlementFacts.length > 0"
              v-model="createForm.affiliateSettlementFactId"
              class="affiliate-settlement-radios"
            >
              <t-radio
                v-for="item in affiliatePaymentPreview.settlementFacts"
                :key="item.settlementFactId"
                :value="item.settlementFactId"
              >
                {{ item.periodLabel }} · 确认结算 {{ formatCents(item.netConfirmedCents) }}（{{ formatBeijingDate(item.settledAt) }}）
              </t-radio>
            </t-radio-group>
            <p v-else>
              该表外合同暂无已确认的施工企业结算事实，请先在项目工作台登记并确认表外结算，或切换为「已签结算最近确认一期」。
            </p>
          </template>
        </div>

        <div
          v-if="isAffiliateContractFact && createForm.sourceType === 'affiliate_direct_payment'"
          class="signed-settlement-basis"
          aria-label="表外合同直接付款依据"
        >
          <p v-if="affiliatePreviewBusy">
            正在读取表外合同直接付款额度…
          </p>
          <t-alert
            v-else-if="affiliatePreviewError"
            theme="error"
            :message="affiliatePreviewError"
          />
          <template v-else-if="affiliatePaymentPreview">
            <strong>
              表外直接付款合同：{{ affiliatePaymentPreview.externalContractReference }} · 签约施工企业：{{ affiliatePaymentPreview.affiliateNameSnapshot }}
            </strong>
            <span>
              合同金额 {{ affiliatePaymentPreview.amountNature === 'uncapped' ? '无固定总价' : formatCents(affiliatePaymentPreview.effectiveContractAmountCents) }}
              · 已实付 {{ formatCents(affiliatePaymentPreview.actualPaidCents) }}
              <template v-if="hasPositiveCents(affiliatePaymentPreview.proxyPaidCents)">
                · 已代付 {{ formatCents(affiliatePaymentPreview.proxyPaidCents) }}
              </template>
              · 在途及已批待付占用 {{ formatCents(affiliatePaymentPreview.outstandingPaymentRequestCents) }}
              · 当前可申请 {{ affiliatePaymentPreview.remainingDirectPaymentCents === null ? '按审批把关（无固定总价）' : formatCents(affiliatePaymentPreview.remainingDirectPaymentCents) }}
            </span>
            <p>
              本合同属于直接付款类表外合同，可直接填写付款事项与金额计算说明发起施工企业付款需求审批。
            </p>
          </template>
        </div>

        <div
          v-if="createForm.sourceType === 'signed_settlement' && !showSettlementBlockedGuidance"
          class="signed-settlement-basis"
          aria-label="已签结算付款依据"
        >
          <template v-if="isAffiliateContractFact">
            <p v-if="affiliatePreviewBusy">
              正在读取表外合同已签结算依据…
            </p>
            <t-alert
              v-else-if="affiliatePreviewError"
              theme="error"
              :message="affiliatePreviewError"
            />
            <template v-else-if="affiliatePaymentPreview?.latestConfirmedSignedSettlement">
              <strong>
                最近确认：{{ affiliatePaymentPreview.latestConfirmedSignedSettlement.number || '已签结算' }} · 本期 {{ affiliatePaymentPreview.latestConfirmedSignedSettlement.amountYuan }} 元
              </strong>
              <span>
                累计已确认结算 {{ formatCents(affiliatePaymentPreview.totalConfirmedSettledCents) }}
                <template v-if="hasPositiveCents(affiliatePaymentPreview.confirmedSignedRetentionWithheldCents)">
                  · 扣留质保金 {{ formatCents(affiliatePaymentPreview.confirmedSignedRetentionWithheldCents ?? '0') }}
                </template>
                · 已实付 {{ formatCents(affiliatePaymentPreview.actualPaidCents) }}
                <template v-if="hasPositiveCents(affiliatePaymentPreview.proxyPaidCents)">
                  · 已代付 {{ formatCents(affiliatePaymentPreview.proxyPaidCents) }}
                </template>
                · 在途及已批待付占用 {{ formatCents(affiliatePaymentPreview.outstandingPaymentRequestCents) }}
                · 当前可申请 {{ formatCents(affiliatePaymentPreview.remainingSettlementPayableCents) }}
              </span>
              <p>
                施工企业付款需求上限按表外合同累计已确认结算扣减已付及在途占用计算。
              </p>
            </template>
            <p v-else>
              该表外合同暂无已确认的已签结算，可切换「表外合同已确认结算」或先完成结算复核。
            </p>
          </template>
          <template v-else>
          <p v-if="signedSettlementBasisBusy">
            正在读取最近确认的已签结算…
          </p>
          <t-alert
            v-else-if="signedSettlementBasisError"
            theme="error"
            :message="signedSettlementBasisError"
          />
          <template v-else-if="latestSignedSettlement">
            <strong>
              最近确认：{{ latestSignedSettlement.number }} · 本期 {{ latestSignedSettlement.amountYuan }} 元
            </strong>
            <span v-if="signedSettlementBasis">
              合同累计结算 {{ signedSettlementBasis.confirmedYuan }} 元
              <template v-if="signedSettlementBasis.downstreamCapacity">
                · 已登记付款及代付 {{ signedSettlementBasis.downstreamCapacity.recordedPaidYuan }} 元
                · 未结占用 {{ signedSettlementBasis.downstreamCapacity.outstandingYuan }} 元
                · 可付 {{ formatCents(signedSettlementBasis.downstreamCapacity.wholeCentLimit) }}
                <template v-if="Number(signedSettlementBasis.downstreamCapacity.unsettledAdvanceYuan) > 0">
                  · 尚未结算预付款 {{ signedSettlementBasis.downstreamCapacity.unsettledAdvanceYuan }} 元
                </template>
                <template v-if="Number(signedSettlementBasis.downstreamCapacity.overpayYuan) > 0">
                  · 超付 {{ signedSettlementBasis.downstreamCapacity.overpayYuan }} 元
                </template>
                <template v-if="signedSettlementBasis.downstreamCapacity.suspended">
                  · 已暂停（合同累计可付余额不足）
                </template>
              </template>
            </span>
            <p
              v-if="signedSettlementBasis?.paymentAgreementText"
              class="signed-settlement-basis__agreement"
            >
              <strong>付款约定原文</strong>
              {{ signedSettlementBasis.paymentAgreementText }}
            </p>
            <p>
              付款上限按合同累计结算扣减已占用计算；本期为负数时不直接当作可付金额，合同约定比例也不会单独阻断。
            </p>
          </template>
          <p v-else>
            该合同暂无已确认的已签结算，请先在结算工作台完成主管复核。
          </p>
          </template>
        </div>

        <h3 id="payment-request-fields" class="create-grid__section-heading">申请信息</h3>

        <template v-if="requiresPaymentMatterAndExplanation">
          <label class="create-field create-field--wide">
            <span>付款事项 <b aria-hidden="true">*</b></span>
            <t-input
              v-model="createForm.paymentMatter"
              :placeholder="isContractAdvanceSource ? '例如：按合同约定支付首批材料备料预付款' : '请填写本次付款事项'"
              :maxlength="500"
            />
          </label>
          <label class="create-field create-field--wide">
            <span>金额计算说明 <b aria-hidden="true">*</b></span>
            <t-textarea
              v-model="createForm.amountCalculationExplanation"
              :placeholder="isContractAdvanceSource ? '例如：合同总额 100 万元 × 20% = 20 万元，发货结算后抵扣' : '请填写金额计算依据与说明'"
              :maxlength="2000"
            />
          </label>
        </template>

        <label class="create-field">
          <span>{{ paymentEntryFieldLabel("code", "付款编号") }} <b aria-hidden="true">*</b></span>
          <t-input
            v-model="createForm.code"
            placeholder="FK-2026-007"
          />

        </label>

        <div class="create-field">
          <span>
            {{ paymentEntryFieldLabel('requestedAmountYuan', '申请金额') }}
            <span class="jg-required-mark" aria-hidden="true">*</span>
          </span>
          <JgMoneyInput
            v-model="createForm.requestedAmountYuan"
            unit="yuan"
            :aria-label="paymentEntryFieldLabel('requestedAmountYuan', '申请金额')"
            placeholder="请输入申请金额"
            required
          />
        </div>

        <JgDuplicateRadarAlert
          business-type="payment_request"
          :project-id="createForm.projectId"
          :counterparty-name="selectedContract?.counterparty"
          :amount-yuan="createForm.requestedAmountYuan"
        />
      </div>

      <t-alert
        v-if="selectedContract"
        class="payment-route-alert"
        theme="info"
        :title="contractPaymentRouteTitle"
        :message="contractPaymentRouteDescription"
      />

      <SignedSettlementPaymentBasisPanel
        v-if="selectedContract && !isAffiliateContractFact && createForm.projectId && contractPaymentRoute === 'settlement_required'"
        :project-id="createForm.projectId"
        :contract-id="selectedContract.contractId"
        :contract-type-key="selectedContract.contractTypeKey ?? undefined"
      />

      <div
        v-if="createForm.sourceType === 'contract_due' || createForm.sourceType === 'contract_advance'"
        class="preview-actions"
      >
        <t-button
          variant="outline"
          :loading="previewBusy"
          :disabled="!selectedContract || loadingContracts"
          @click="loadContractPaymentPreview"
        >
          {{
            createForm.sourceType === "contract_advance"
              ? "核对预付款额度"
              : contractPaymentRoute === "generic_direct"
                ? "核对付款约定"
                : "校验可付款额度"
          }}
        </t-button>
        <div
          v-if="visibleContractPaymentPreview"
          class="preview-strip"
        >
          <span>{{ visibleContractPaymentPreview.contract.contractNo }}</span>
          <span v-if="createForm.sourceType === 'contract_advance'">付款依据：合同预付款（实付不计成本，后续结算自动抵扣）</span>
          <span v-else-if="contractPaymentRoute === 'generic_direct'">付款依据：已生效付款条款</span>
          <span v-else>纳入 {{ visibleContractPaymentPreview.includedSettlements.length }} 张结算</span>
        </div>
      </div>

      <div
        v-if="visibleContractPaymentPreview && createForm.sourceType === 'contract_advance'"
        class="application-preview"
      >
        <section
          class="direct-payment-basis"
          aria-label="合同预付款依据"
        >
          <div>
            <strong>已生效合同付款约定</strong>
          </div>
          <p>{{ visibleContractPaymentPreview.paymentAgreementText || "当前合同未填写付款约定正文，请在付款事项和金额计算说明中写明依据。" }}</p>
          <p>合同预付款实付后仅减少项目资金余额，不提前计入项目成本，后续录入结算单时自动抵扣。</p>
        </section>

        <div
          class="capacity-explanation"
          aria-label="合同预付款金额关系"
        >
          <span class="capacity-explanation__title">金额关系</span>
          <div
            v-for="item in contractPaymentCapacityExplanation"
            :key="item.label"
            class="capacity-explanation-item"
          >
            <strong>{{ item.label }}</strong>
            <b>{{ item.value }}</b>
            <span v-if="item.note">{{ item.note }}</span>
          </div>
        </div>

        <t-alert
          v-if="liveAdvanceEvaluation?.exceedsContractLimit"
          theme="error"
          title="超出有效合同剩余额度"
          :message="liveAdvanceEvaluation.limitErrorMessage || ''"
        />
        <t-alert
          v-else-if="liveAdvanceEvaluation?.exceedsThreshold"
          theme="error"
          :title="liveAdvanceEvaluation.warningLabel || '预付超 30% 重点关注'"
          :message="liveAdvanceEvaluation.warningMessage || ''"
        />
        <t-alert
          v-else-if="liveAdvanceEvaluation?.unlimitedTotal"
          theme="info"
          :title="liveAdvanceEvaluation.warningLabel || '无固定总价合同'"
          :message="liveAdvanceEvaluation.warningMessage || ''"
        />
      </div>

      <div
        v-if="visibleContractPaymentPreview && contractPaymentRoute === 'generic_direct'"
        class="application-preview"
      >
        <section
          class="direct-payment-basis"
          aria-label="合同直接付款依据"
        >
          <div>
            <strong>已生效付款条款</strong>
          </div>
          <template v-if="textAgreement">
            <p>{{ textAgreement.agreementText }}</p>
            <p v-if="visibleContractPaymentPreview.capacity.maxRequestableCents === null">
              合同总价未确定，无法计算余额。请按实际付款事项填写金额和依据。
            </p>
          </template>
          <p v-else>
            {{ resolvedDirectStage?.disabledReason || "按已生效合同付款约定直接申请，提交时会核对合同可用额度。" }}
          </p>
        </section>

        <div
          class="capacity-explanation"
          aria-label="合同直接付款金额关系"
        >
          <span class="capacity-explanation__title">金额关系</span>
          <div
            v-for="item in textAgreement ? contractPaymentCapacityExplanation : genericDirectCapacityItems"
            :key="item.label"
            class="capacity-explanation-item"
          >
            <strong>{{ item.label }}</strong>
            <b>{{ item.value }}</b>
          </div>
        </div>
      </div>
    </section>

    <JgInvoiceSlotCard
      v-if="selectedContract"
      v-model="invoiceSlotDraft"
      :reference-amount-yuan="createForm.requestedAmountYuan"
      :payment-agreement-text="agreementTextForInvoiceCheck"
      :structured-requires-invoice="structuredRequiresInvoiceFlag"
    />

    <PaymentConfirmationSummary
      v-if="selectedContract"
      :items="confirmationItems"
      note="额度、已付与待付金额来自系统校验；提交时会再次核对。"
    />

    <footer id="payment-request-review" class="create-actions">
      <div>
        <strong>提交前检查</strong>
        <span :class="{ 'create-actions__blocked': Boolean(submitDisabledReason) }">{{ submitDisabledReason || "信息已具备，可以提交并完成最终校验。" }}</span>
      </div>
      <t-button
        v-if="!editingPayment"
        variant="outline"
        :disabled="createBusy"
        @click="requestBackToLedger"
      >
        放弃填写
      </t-button>
      <t-button
        v-else
        variant="outline"
        :disabled="createBusy"
        @click="router.push(`/付款管理/${encodeURIComponent(editingPayment.code)}`)"
      >
        返回付款详情
      </t-button>
      <t-button
        v-if="editingPayment"
        variant="outline"
        :loading="draftSaveBusy"
        :disabled="createBusy || Boolean(submitDisabledReason)"
        @click="saveEditingPaymentDraft"
      >
        保存草稿
      </t-button>
      <t-button
        v-else-if="draftEnabled"
        variant="outline"
        :loading="formDraft.status.value === 'saving'"
        :disabled="createBusy || formDraft.status.value === 'conflict'"
        @click="handleSaveDraftAndStartNext"
      >
        存稿并录下一笔
      </t-button>
      <t-button
        theme="primary"
        :loading="createBusy"
        :disabled="draftSaveBusy || Boolean(submitDisabledReason)"
        @click="submitCreatePayment"
      >
        {{ editingPayment ? "保存并提交审批" : "创建付款申请" }}
      </t-button>
    </footer>
    </template>

    <t-dialog
      attach="body"
      v-model:visible="bindingSwitchDialogVisible"
      header="确认切换付款绑定依据"
      :confirm-btn="{ content: '确认切换', theme: 'warning' }"
      cancel-btn="取消"
      @confirm="confirmPendingBindingSwitch"
      @close="cancelPendingBindingSwitch"
      @cancel="cancelPendingBindingSwitch"
    >
      <p>切换项目、合同或付款来源将清空与原绑定冲突的结算、付款阶段或付款主体信息，并按新依据重算可付额度，确认切换？</p>
    </t-dialog>

    <SensitiveActionDialog
      v-model="advanceWarningDialogVisible"
      title="预付款已超合同有效总额 30%，确认提交审批？"
      :description="liveAdvanceEvaluation?.warningMessage || '本次或累计合同预付款已超过 30% 重点关注线，提交后将标红提醒各节点审批人重点核查。'"
      confirm-text="确认提交审批"
      confirm-theme="danger"
      @confirm="confirmAdvanceWarningSubmit"
      @cancel="advanceWarningDialogVisible = false"
    />
  </section>
</template>

<script setup lang="ts">
import {
  canPerform,
  hasNavigationEntryAccess,
  isDirectPaymentContract,
  type ContractBusinessOptionReadModel
} from "@jiangkong/shared-domain";
import { getActiveStoreRegistry } from "../../stores/reactive-store";
import { toastSuccess } from "../../lib/feedback-toast";
import { computed, nextTick, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { formatUnknownApiError } from "../../api/error-message";
import { useAuthStore } from "../../auth/auth.store";
import { formatBeijingDate, todayBeijingDate } from "../../lib/date-display";
import type { UserFormDraftDetail, UserFormDraftSummary } from "../../api/user-form-draft.api";
import {
  createPaymentRequest,
  fetchAffiliateContractPaymentApplication,
  fetchContractPaymentApplication,
  fetchPaymentActionCapability,
  fetchPaymentCreateCapability,
  fetchPaymentContractOptions,
  fetchPaymentDetail,
  fetchProjects,
  reviseAndSubmitPaymentRequest,
  savePaymentRequestDraft,
  type AffiliateContractPaymentApplicationReadModel,
  type ProjectOptionReadModel
} from "../../api/core-flow-read.api";
import BusinessFeedback from "../../components/BusinessFeedback.vue";
import JgBusinessRecordLink from "../../components/JgBusinessRecordLink.vue";
import JgPageHeader from "../../components/JgPageHeader.vue";
import JgDuplicateRadarAlert from "../../components/JgDuplicateRadarAlert.vue";
import JgFormDraftBar from "../../components/JgFormDraftBar.vue";
import JgFormDraftListPanel from "../../components/JgFormDraftListPanel.vue";
import JgInvoiceSlotCard, {
  createEmptyInvoiceSlotDraft,
  formatInvoiceSlotSummary,
  resolveInvoiceRequirementLabel,
  type InvoiceSlotDraft
} from "../../components/JgInvoiceSlotCard.vue";
import JgMoneyInput from "../../components/JgMoneyInput.vue";
import JgStatusTag from "../../components/JgStatusTag.vue";
import { resolveContractTypeDisplayBadges } from "../../components/contract-type-picker.config";
import PaymentConfirmationSummary from "../../components/PaymentConfirmationSummary.vue";
import SensitiveActionDialog from "../../components/SensitiveActionDialog.vue";
import SignedSettlementPaymentBasisPanel from "./SignedSettlementPaymentBasisPanel.vue";
import {
  fetchSignedSettlementPaymentBasis,
  type ConfirmedPaymentSettlement
} from "../../api/signed-contract-settlement.api";
import type { PaymentConfirmationSummaryItem } from "../../components/payment-confirmation-summary.config";
import { useServerFormDraft } from "../../composables/useServerFormDraft";
import { notifySaveDraftAndStartNextResult } from "../../lib/form-draft-next";
import { centsTextToInputYuanText, formatCentsDisplay, yuanTextToCentsText } from "../../lib/money";
import { APPROVAL_SUBMIT_SMS_DIGEST_HINT } from "../../lib/duty-sms-status";
import { readSingleRouteQuery } from "../../lib/new-tab-navigation";
import { useUnsavedChangesGuard } from "../../lib/use-unsaved-changes-guard";
import {
  buildPaymentCreatePayload,
  contractOptionValue,
  findContractOption,
  findPreselectedPaymentContract,
  findSettlementOption,
  toContractSelectOptions,
  toSettlementSelectOptions
} from "../contracts/contract-business-options.config";
import type { PaymentCreateSourceType } from "./payment-list.config";
import {
  affiliatePaymentCreateSourceOptions,
  canShowContractPaymentApplicationPreview,
  evaluateClientAdvanceWarning,
  paymentCreateSourceOptions,
  resolveDefaultDirectPaymentStage,
  toGenericDirectCapacityItems,
  toPaymentCapacityExplanationItems
} from "./payment-list.config";

const router = useRouter();
const route = useRoute();
const authStore = getActiveStoreRegistry() ? useAuthStore() : null;
const canCreatePayment = computed(() => {
  if (!authStore?.user) return true;
  return canPerform("payment.create", [
    ...(authStore.user.roleKeys ?? []),
    ...(authStore.user.globalRoleKeys ?? [])
  ]);
});
const canOpenPaymentLedger = computed(() => {
  if (!authStore?.user) return false;
  return hasNavigationEntryAccess(
    "ledger_payment",
    authStore.user.roleKeys,
    authStore.user.globalRoleKeys
  );
});
const canOpenPaymentWorkbench = computed(() => {
  if (!authStore?.user) return true;
  return hasNavigationEntryAccess(
    "payment_workbench",
    authStore.user.roleKeys,
    authStore.user.globalRoleKeys
  );
});
const canOpenPaymentPlans = computed(() => {
  if (!authStore?.user) return false;
  return hasNavigationEntryAccess(
    "project_fund_plan",
    authStore.user.roleKeys,
    authStore.user.globalRoleKeys
  );
});
const SIGNED_SETTLEMENT_REGISTRATION_ROLE_SET = new Set<string>([
  "contract_staff",
  "contract_director"
]);
const canOpenSignedSettlementRegistration = computed(() => {
  if (!authStore?.user) return false;
  return [
    ...(authStore.user.roleKeys ?? []),
    ...(authStore.user.globalRoleKeys ?? [])
  ].some((role) => SIGNED_SETTLEMENT_REGISTRATION_ROLE_SET.has(role));
});
const canOpenProjectWorkbench = computed(() => {
  if (!authStore?.user) return false;
  return hasNavigationEntryAccess(
    "project_workbench",
    authStore.user.roleKeys,
    authStore.user.globalRoleKeys
  );
});
const canOpenAffiliateSettlementRegistration = computed(() => {
  if (!authStore?.user || !canOpenProjectWorkbench.value) return false;
  return canPerform("project.affiliate_settlement_fact.record", [
    ...(authStore.user.roleKeys ?? []),
    ...(authStore.user.globalRoleKeys ?? [])
  ]);
});
const canCreatePaymentPlan = computed(() => {
  if (!authStore?.user) return false;
  return canPerform("payment_plan.create", [
    ...(authStore.user.roleKeys ?? []),
    ...(authStore.user.globalRoleKeys ?? [])
  ]);
});
const paymentPlanEntryLocation = computed(() => {
  const path = canCreatePaymentPlan.value ? "/项目资金计划/新建" : "/项目资金计划";
  return createForm.projectId ? { path, query: { projectId: createForm.projectId } } : path;
});
const createBusy = ref(false);
const draftSaveBusy = ref(false);
const previewBusy = ref(false);
const editPaymentId = computed(
  () => readSingleRouteQuery(route.query, "editPaymentId") || readSingleRouteQuery(route.query, "resubmitPaymentId")
);
const editingPayment = ref<{ id: string; code: string; expectedUpdatedAt: string } | null>(null);
const bindingSwitchDialogVisible = ref(false);
const pendingBindingSwitch = ref<{
  kind: "project" | "contract" | "source";
  value: string;
} | null>(null);
const message = ref("");
const messageState = ref<"success" | "error" | "info">("info");
const messageErrorSource = ref<"projects" | "contracts" | "preview" | "submit">("projects");
const invoiceSlotDraft = ref<InvoiceSlotDraft>(createEmptyInvoiceSlotDraft());
const projects = ref<ProjectOptionReadModel[]>([]);
const contracts = ref<ContractBusinessOptionReadModel[]>([]);
const loadingProjects = ref(false);
const loadingContracts = ref(false);
const contractsLoadError = ref(false);
const pendingPreselectContract = ref(
  typeof route.query.contract === "string" ? route.query.contract.trim() : ""
);
const contractPaymentPreview = ref<Awaited<ReturnType<typeof fetchContractPaymentApplication>> | null>(null);
const paymentEntryDefinition = ref<Awaited<ReturnType<typeof fetchPaymentCreateCapability>>["businessEntry"]>();
const previewContractVersionId = ref("");
const advanceWarningDialogVisible = ref(false);
const allowNavigation = ref(false);
const draftListPanelRef = ref<InstanceType<typeof JgFormDraftListPanel> | null>(null);
const draftRecheckWarnings = ref<string[]>([]);
const projectsInitialized = ref(false);
const draftEnabled = computed(
  () => !editPaymentId.value
);
const createForm = reactive({
  projectId: "",
  contractOptionValue: "",
  settlementOptionValue: "",
  signedSettlementId: "",
  affiliateContractFactId: "",
  affiliateSettlementFactId: "",
  paymentTermsStageId: "",
  paymentMatter: "",
  amountCalculationExplanation: "",
  sourceType: "contract_due" as PaymentCreateSourceType,
  code: `FK-${todayBeijingDate().slice(0, 4)}-${String(Date.now()).slice(-4)}`,
  requestedAmountYuan: ""
});
const signedSettlementBasis = ref<Awaited<ReturnType<typeof fetchSignedSettlementPaymentBasis>> | null>(null);
const signedSettlementBasisBusy = ref(false);
const signedSettlementBasisError = ref("");
const latestSignedSettlement = computed<ConfirmedPaymentSettlement | null>(
  () => signedSettlementBasis.value?.latestConfirmed ?? null
);
const affiliatePaymentPreview = ref<AffiliateContractPaymentApplicationReadModel | null>(null);
const affiliatePreviewBusy = ref(false);
const affiliatePreviewError = ref("");
let signedSettlementBasisGeneration = 0;
let affiliatePreviewGeneration = 0;
let previewGeneration = 0;

const projectSelectOptions = computed(() =>
  projects.value.map((project) => ({
    label: `${project.code} · ${project.name}`,
    value: project.id
  }))
);
function isEffectiveContractOption(contract: ContractBusinessOptionReadModel): boolean {
  return contract.contractStatus === "effective" || contract.contractStatusLabel === "已生效";
}

const contractSelectOptions = computed(() =>
  toContractSelectOptions(contracts.value, "payment").map((option) => {
    if (!option.disabled) return option;
    const reason =
      option.record.paymentUnavailableReason?.trim() ||
      (isEffectiveContractOption(option.record) ? "当前无剩余可申请结算额" : "合同尚未生效");
    const statusPrefix =
      isEffectiveContractOption(option.record) && !reason.includes("已生效")
        ? `已生效 · ${reason}`
        : reason;
    return {
      ...option,
      label: `${option.label}（${statusPrefix}）`
    };
  })
);
const payableContractCount = computed(
  () => contracts.value.filter((contract) => contract.canCreatePayment).length
);
const effectiveUnpayableContracts = computed(
  () => contracts.value.filter((contract) => !contract.canCreatePayment && isEffectiveContractOption(contract))
);
const nonEffectiveUnpayableContracts = computed(
  () => contracts.value.filter((contract) => !contract.canCreatePayment && !isEffectiveContractOption(contract))
);
const effectiveUnavailableReasons = computed(() =>
  Array.from(
    new Set(
      effectiveUnpayableContracts.value.map(
        (contract) => contract.paymentUnavailableReason?.trim() || "当前无剩余可申请结算额"
      )
    )
  )
);
const showNoPayableContractsNotice = computed(
  () =>
    !loadingProjects.value &&
    !loadingContracts.value &&
    Boolean(createForm.projectId) &&
    !contractsLoadError.value &&
    payableContractCount.value === 0
);
const contractSelectPlaceholder = computed(() => {
  if (loadingContracts.value) return "正在加载项目合同…";
  if (!createForm.projectId) return "请先选择项目";
  if (contracts.value.length === 0) return "当前项目暂无可付款合同";
  if (payableContractCount.value === 0) {
    if (effectiveUnpayableContracts.value.length > 0 && nonEffectiveUnpayableContracts.value.length === 0) {
      return "当前项目已生效合同暂无可发起付款项";
    }
    if (effectiveUnpayableContracts.value.length > 0) {
      return "当前项目暂无可发起付款的合同";
    }
    return "当前项目暂无已生效可付款合同";
  }
  return "请选择合同（可输入编号、名称或收款方搜索）";
});
const noPayableContractsTitle = computed(() => {
  if (contracts.value.length === 0) {
    return "当前项目暂无已录入的可付款下游合同";
  }
  if (effectiveUnpayableContracts.value.length > 0 && nonEffectiveUnpayableContracts.value.length === 0) {
    return `当前项目 ${effectiveUnpayableContracts.value.length} 份已生效合同暂不可发起付款`;
  }
  return `当前项目 ${contracts.value.length} 份合同均暂不可发起付款`;
});
const noPayableContractsMessage = computed(() => {
  if (contracts.value.length === 0) {
    return "当前项目尚未录入可付款下游合同，因此无法在此选择合同。若合同尚未签订但急需付款，请前往「待补合同暂付款」办理。";
  }
  if (effectiveUnpayableContracts.value.length > 0 && nonEffectiveUnpayableContracts.value.length === 0) {
    return `当前项目已有 ${effectiveUnpayableContracts.value.length} 份合同已生效，当前暂不可发起付款（${effectiveUnavailableReasons.value.join("；")}），并非合同尚未生效。若为结算额度已全额申请，请待后续结算生效或质保金到期后再申请；若另有未签合同急需付款，请前往「待补合同暂付款」办理。`;
  }
  if (effectiveUnpayableContracts.value.length > 0) {
    return `当前项目共有 ${contracts.value.length} 份合同：其中 ${effectiveUnpayableContracts.value.length} 份合同已生效但暂不可发起付款（${effectiveUnavailableReasons.value.join("；")}），另有 ${nonEffectiveUnpayableContracts.value.length} 份合同尚未生效。若合同尚未签订但急需付款，请前往「待补合同暂付款」办理。`;
  }
  return `当前项目已录入 ${contracts.value.length} 份合同，但目前均未生效或尚未确认可付款，因此下拉选项均为不可选状态。若合同尚未签订但急需付款，请前往「待补合同暂付款」办理。`;
});
const selectedProject = computed(() =>
  projects.value.find((project) => project.id === createForm.projectId) ?? null
);
const selectedContract = computed(() =>
  findContractOption(contracts.value, createForm.contractOptionValue)
);
const settlementSelectOptions = computed(() => toSettlementSelectOptions(selectedContract.value));
const selectedSettlement = computed(() =>
  findSettlementOption(selectedContract.value, createForm.settlementOptionValue)
);
const settlementContractTypeKeys = new Set([
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract",
  "other",
  "general_settlement",
  "generic_contract",
  "generic"
]);
const isAffiliateContractFact = computed(
  () => selectedContract.value?.contractSourceKind === "affiliate_contract_fact"
);
const contractPaymentRoute = computed<
  "unselected" | "generic_direct" | "settlement_required" | "unsupported"
>(() => {
  const contract = selectedContract.value;
  if (!contract) return "unselected";
  if (
    contract.canApplyContractDirectPayment === true ||
    isDirectPaymentContract(contract.contractTypeKey, contract.settlementMode)
  ) return "generic_direct";
  return settlementContractTypeKeys.has(contract.contractTypeKey ?? "")
    ? "settlement_required"
    : "unsupported";
});
const isAffiliatePayment = computed(() => selectedContract.value?.paymentSubjectType === "affiliate");
const isContractAdvanceSource = computed(() => createForm.sourceType === "contract_advance");
const selectedContractTypeBadges = computed(() => {
  const contract = selectedContract.value;
  if (!contract) return null;
  if (contractPaymentRoute.value === "unsupported") {
    return {
      categoryLabel: "合同类型待确认",
      settlementBadge: { label: "待核对口径", shortLabel: "待核对", tone: "warning" as const },
      combinedLabel: "合同类型待确认"
    };
  }
  return resolveContractTypeDisplayBadges(contract.contractTypeKey, {
    settlementMode: contract.settlementMode ?? null,
    relationship: isAffiliateContractFact.value ? "outside" : "inside",
    canApplyContractDirectPayment:
      contract.canApplyContractDirectPayment === true ||
      isDirectPaymentContract(contract.contractTypeKey, contract.settlementMode)
  });
});
const selectedContractAmountText = computed(() => {
  const contract = selectedContract.value;
  if (!contract) return "—";
  return contract.amountCents ? formatCents(contract.amountCents) : "无固定总价";
});
const selectedContractAllowedMethodsSummary = computed(() => {
  if (contractPaymentRoute.value === "generic_direct") {
    return isAffiliateContractFact.value
      ? "当前合同允许按合同约定发起表外直接付款（不办结算、禁预付款）；实付后须另办履约确认计入成本。"
      : "当前合同允许按已生效合同付款约定直接申请付款（不办结算、禁预付款）；实付后须在合同详情另办履约确认计入成本。";
  }
  if (contractPaymentRoute.value === "unsupported") {
    return "当前合同类型尚未明确，暂不可判断合法付款方式，请联系合同部核对合同类型。";
  }
  if (isAffiliateContractFact.value) {
    return "当前合同须先办理并确认施工企业结算，再按累计已确认结算发起付款需求审批。";
  }
  if (isAffiliatePayment.value) {
    return "当前合同须先办理并确认结算（已签结算或单张结算），再发起施工企业付款需求审批。";
  }
  return "当前合同须先办理结算再付款（支持已签结算最近确认一期或单张结算）；如需先款后货，可选择「合同预付款」。";
});
const availablePaymentSourceOptions = computed(() => {
  if (["unselected", "unsupported"].includes(contractPaymentRoute.value)) return [];
  if (isAffiliateContractFact.value) {
    const allowed =
      contractPaymentRoute.value === "generic_direct"
        ? new Set<PaymentCreateSourceType>(["affiliate_direct_payment"])
        : new Set<PaymentCreateSourceType>(["affiliate_settlement_fact", "signed_settlement"]);
    return affiliatePaymentCreateSourceOptions.filter((option) => allowed.has(option.value));
  }
  const allowed = contractPaymentRoute.value === "generic_direct"
    ? new Set<PaymentCreateSourceType>(["contract_due"])
    : isAffiliatePayment.value
      ? new Set<PaymentCreateSourceType>(["signed_settlement", "settlement"])
      : new Set<PaymentCreateSourceType>(["contract_advance", "signed_settlement", "settlement"]);
  return paymentCreateSourceOptions.filter((option) => allowed.has(option.value));
});
const canSwitchToContractAdvance = computed(() =>
  availablePaymentSourceOptions.value.some((option) => option.value === "contract_advance")
);
const canViewSelectedContractDetail = computed(() =>
  Boolean(
    selectedContract.value &&
      !isAffiliateContractFact.value &&
      selectedContract.value.contractId
  )
);
const showSettlementBlockedActions = computed(() =>
  Boolean(
    (!isAffiliateContractFact.value && canOpenSignedSettlementRegistration.value) ||
      (isAffiliateContractFact.value && canOpenAffiliateSettlementRegistration.value) ||
      canViewSelectedContractDetail.value
  )
);
const showSettlementBlockedGuidance = computed(() => {
  if (!selectedContract.value || contractPaymentRoute.value !== "settlement_required") {
    return false;
  }
  if (createForm.sourceType === "settlement") {
    return settlementSelectOptions.value.length === 0;
  }
  if (createForm.sourceType === "signed_settlement") {
    if (isAffiliateContractFact.value) {
      return (
        !affiliatePreviewBusy.value &&
        !affiliatePreviewError.value &&
        !affiliatePaymentPreview.value?.latestConfirmedSignedSettlement
      );
    }
    return (
      !signedSettlementBasisBusy.value &&
      !signedSettlementBasisError.value &&
      !latestSignedSettlement.value
    );
  }
  if (createForm.sourceType === "affiliate_settlement_fact" && isAffiliateContractFact.value) {
    return (
      !affiliatePreviewBusy.value &&
      !affiliatePreviewError.value &&
      Boolean(affiliatePaymentPreview.value) &&
      affiliatePaymentPreview.value!.settlementFacts.length === 0
    );
  }
  return false;
});
const settlementBlockedTitle = computed(() => {
  const categoryLabel = selectedContractTypeBadges.value?.categoryLabel || "当前合同";
  return `当前合同为${categoryLabel}（需先结算后付款），暂不可直接付款`;
});
const settlementBlockedMessage = computed(() => {
  if (isAffiliateContractFact.value) {
    if (canOpenAffiliateSettlementRegistration.value) {
      return "当前暂无可用的已确认表外结算，请先在项目工作台登记并确认表外结算；若本协议无需结算、属建档误选，请联系合同部主管核对。";
    }
    return "当前暂无可用的已确认表外结算，请联系合同部在项目工作台补录并确认表外结算；若本协议无需结算、属建档误选，请联系合同部主管核对。";
  }
  if (!canOpenSignedSettlementRegistration.value) {
    if (canSwitchToContractAdvance.value) {
      return "当前暂无可用的已确认结算，请联系合同员或合同部主管在结算工作台补录已签结算。如需先款后货可切换上方「合同预付款」；若本协议无需结算、属建档误选，请联系合同部主管核对。";
    }
    return "当前暂无可用的已确认结算，请联系合同员或合同部主管在结算工作台补录已签结算；若本协议无需结算、属建档误选，请联系合同部主管核对。";
  }
  if (canSwitchToContractAdvance.value) {
    return "当前暂无可用的已确认结算。如需先款后货可切换上方「合同预付款」；若本协议无需结算、属建档误选，请联系合同部主管核对。";
  }
  return "当前暂无可用的已确认结算，请先完成结算登记与确认；若本协议无需结算、属建档误选，请联系合同部主管核对。";
});
const paymentSourceSelectOptions = computed(() => {
  if (availablePaymentSourceOptions.value.length > 0) {
    return availablePaymentSourceOptions.value;
  }
  const placeholderLabel = !selectedContract.value
    ? "请先选择合同"
    : contractPaymentRoute.value === "unsupported"
      ? "合同类型待确认，暂不可选"
      : "暂无可选付款来源";
  return [{ value: createForm.sourceType, label: placeholderLabel }];
});
const contractPaymentRouteTitle = computed(() =>
  contractPaymentRoute.value === "generic_direct"
    ? "按合同直接付款"
    : contractPaymentRoute.value === "unsupported"
      ? "合同类型待确认"
      : "从生效结算发起付款"
);
const contractPaymentRouteDescription = computed(() =>
  contractPaymentRoute.value === "generic_direct"
    ? "依据生效的合同付款约定办理。提交时会核对约定和可用额度。"
    : contractPaymentRoute.value === "unsupported"
      ? "当前合同类型尚未明确，不能判断合法付款来源。请先由合同部核对合同类型。"
      : isAffiliatePayment.value
        ? "施工企业付款从已生效结算发起。"
        : "需要结算的合同从已生效结算发起付款；我方合同先款后货也可申请合同预付款。"
);
const paymentSourceHint = computed(() => {
  if (!selectedContract.value) return "请先选择合同，系统将按合同类型限定付款来源。";
  if (contractPaymentRoute.value === "unsupported") {
    return "请先由合同部明确合同类型，再发起付款申请。";
  }
  return contractPaymentRoute.value === "generic_direct"
    ? "只能依据已生效合同版本和合同付款约定办理。"
    : isAffiliatePayment.value
      ? "请选择已生效结算。"
      : "先款后货可选「合同预付款」，已出结算可选「已签结算」或「单张结算」。";
});
const selectedContractHint = computed(() => {
  const contract = selectedContract.value;
  if (contract) {
    if (contract.paymentUnavailableReason) return contract.paymentUnavailableReason;
    return contractPaymentRoute.value === "generic_direct"
      ? "可按该合同已生效的付款约定申请。"
      : "请从该合同已生效的结算发起付款。";
  }
  if (!createForm.projectId) return "请先选择项目和合同";
  if (loadingContracts.value) return "正在加载当前项目的合同列表…";
  if (contractsLoadError.value) return "项目合同加载失败，请重新选择项目或检查权限后重试。";
  if (contracts.value.length === 0) {
    return "当前项目尚未录入可付款下游合同；若合同尚未签订但急需付款，可前往「待补合同暂付款」办理。";
  }
  if (payableContractCount.value === 0) {
    if (effectiveUnpayableContracts.value.length > 0 && nonEffectiveUnpayableContracts.value.length === 0) {
      return `当前项目已有 ${effectiveUnpayableContracts.value.length} 份合同已生效，当前暂不可发起付款（${effectiveUnavailableReasons.value.join("；")}）。`;
    }
    if (effectiveUnpayableContracts.value.length > 0) {
      return `当前项目有 ${effectiveUnpayableContracts.value.length} 份合同已生效但暂不可发起付款（${effectiveUnavailableReasons.value.join("；")}），另有 ${nonEffectiveUnpayableContracts.value.length} 份合同尚未生效。`;
    }
    return `当前项目共有 ${contracts.value.length} 份合同，目前均未生效或未确认可付款；若合同尚未签订但急需付款，可前往「待补合同暂付款」办理。`;
  }
  if (contracts.value.length > payableContractCount.value) {
    return `当前项目有 ${payableContractCount.value} 份可付款合同（已置顶，共 ${contracts.value.length} 份），可输入编号、名称或收款方搜索。`;
  }
  return `当前项目有 ${payableContractCount.value} 份可付款合同，可输入编号、名称或收款方搜索。`;
});
const selectedSettlementHint = computed(() => {
  const settlement = selectedSettlement.value;
  if (!settlement) {
    if (
      selectedContract.value &&
      settlementSelectOptions.value.length > 0 &&
      settlementSelectOptions.value.every((option) => option.disabled)
    ) {
      return "合同已生效，但当前无剩余可申请结算额（名下结算已付清或未生效）。";
    }
    return "单张结算付款需选择结算单";
  }
  return settlement.unavailableReason ?? `${settlement.statusLabel} · 可发起单结算付款`;
});
const showContractPaymentPreview = computed(() =>
  canShowContractPaymentApplicationPreview(
    createForm.sourceType,
    contractPaymentPreview.value,
    previewContractVersionId.value,
    selectedContract.value?.contractVersionId ?? ""
  )
);
const visibleContractPaymentPreview = computed(() =>
  showContractPaymentPreview.value ? contractPaymentPreview.value : null
);
const textAgreement = computed(() => visibleContractPaymentPreview.value?.textAgreement ?? null);
const requiresPaymentMatterAndExplanation = computed(
  () =>
    Boolean(textAgreement.value) ||
    isContractAdvanceSource.value ||
    createForm.sourceType === "affiliate_direct_payment"
);
const liveAdvanceEvaluation = computed(() =>
  isContractAdvanceSource.value
    ? evaluateClientAdvanceWarning(
        visibleContractPaymentPreview.value?.advanceSummary,
        createForm.requestedAmountYuan
      )
    : null
);
const resolvedDirectStage = computed(() =>
  resolveDefaultDirectPaymentStage(visibleContractPaymentPreview.value)
);
const contractPaymentCapacityExplanation = computed(() =>
  visibleContractPaymentPreview.value
    ? toPaymentCapacityExplanationItems(visibleContractPaymentPreview.value)
    : []
);
const genericDirectCapacityItems = computed(() => {
  const preview = visibleContractPaymentPreview.value;
  if (!preview) return [];
  return toGenericDirectCapacityItems(preview, resolvedDirectStage.value);
});
const messageTitle = computed(() => {
  if (messageState.value === "error") return "付款申请暂时无法继续";
  if (messageState.value === "success") return "操作成功";
  return "付款工作台提示";
});

interface SavedPaymentCapacitySnapshot {
  projectId?: string;
  contractId?: string;
  contractVersionId?: string;
  signedSettlementId?: string;
  maxRequestableCents?: string | null;
}

function readDraftString(payload: Record<string, unknown>, key: string): string {
  const value = payload[key];
  return typeof value === "string" ? `${value}` : "";
}

function getCurrentMaxRequestableCents(): { cents: string | null; known: boolean } {
  if (isAffiliateContractFact.value && affiliatePaymentPreview.value) {
    const cents =
      createForm.sourceType === "affiliate_direct_payment"
        ? affiliatePaymentPreview.value.remainingDirectPaymentCents
        : affiliatePaymentPreview.value.remainingSettlementPayableCents;
    return { cents, known: true };
  }
  if (createForm.sourceType === "signed_settlement" && signedSettlementBasis.value?.downstreamCapacity) {
    return { cents: signedSettlementBasis.value.downstreamCapacity.wholeCentLimit, known: true };
  }
  if (createForm.sourceType === "settlement" && selectedSettlement.value) {
    return { cents: selectedSettlement.value.payableAmountCents, known: true };
  }
  if (
    (createForm.sourceType === "contract_due" || createForm.sourceType === "contract_advance") &&
    visibleContractPaymentPreview.value
  ) {
    if (contractPaymentRoute.value === "generic_direct" && !textAgreement.value && resolvedDirectStage.value) {
      return { cents: resolvedDirectStage.value.maxRequestableCents, known: true };
    }
    return { cents: visibleContractPaymentPreview.value.capacity.maxRequestableCents, known: true };
  }
  return { cents: null, known: false };
}

function captureCurrentCapacitySnapshot(): SavedPaymentCapacitySnapshot {
  const cap = getCurrentMaxRequestableCents();
  return {
    projectId: createForm.projectId || undefined,
    contractId: selectedContract.value?.contractId || undefined,
    contractVersionId: selectedContract.value?.contractVersionId || undefined,
    signedSettlementId: createForm.signedSettlementId || latestSignedSettlement.value?.id || undefined,
    ...(cap.known ? { maxRequestableCents: cap.cents } : {})
  };
}

function buildPaymentDraftTitle(): string {
  const parts: string[] = [];
  if (selectedProject.value?.name) parts.push(selectedProject.value.name);
  if (selectedContract.value?.contractNo) parts.push(selectedContract.value.contractNo);
  const matter = createForm.paymentMatter.trim();
  if (matter) {
    parts.push(matter.slice(0, 24));
  } else if (!parts.length) {
    parts.push(createForm.code.trim() ? `付款申请 ${createForm.code.trim()}` : "新建付款申请");
  }
  return parts.join(" · ");
}

function buildPaymentDraftAmountText(): string | null {
  const raw = createForm.requestedAmountYuan.trim();
  if (!raw) return null;
  try {
    return formatCentsDisplay(yuanTextToCentsText(raw));
  } catch {
    return `¥${raw}`;
  }
}

function refreshDraftListPanel() {
  void draftListPanelRef.value?.refresh();
}

async function applyPaymentDraft(draft: UserFormDraftDetail) {
  const payload = draft.payload ?? {};
  const warnings: string[] = [];
  draftRecheckWarnings.value = [];
  message.value = "";

  const savedProjectId = readDraftString(payload, "projectId");
  const savedContractOptionValue = readDraftString(payload, "contractOptionValue");
  const savedSettlementOptionValue = readDraftString(payload, "settlementOptionValue");
  const savedAffiliateSettlementFactId = readDraftString(payload, "affiliateSettlementFactId");
  const savedSourceType = readDraftString(payload, "sourceType") as PaymentCreateSourceType;
  const savedCode = readDraftString(payload, "code");
  const savedRequestedAmountYuan = readDraftString(payload, "requestedAmountYuan");
  const savedPaymentMatter = readDraftString(payload, "paymentMatter");
  const savedAmountCalculationExplanation = readDraftString(payload, "amountCalculationExplanation");
  const rawInvoiceSlotDraft = payload.invoiceSlotDraft;
  invoiceSlotDraft.value =
    rawInvoiceSlotDraft && typeof rawInvoiceSlotDraft === "object" && !Array.isArray(rawInvoiceSlotDraft)
      ? {
          ...createEmptyInvoiceSlotDraft(),
          ...(rawInvoiceSlotDraft as Partial<InvoiceSlotDraft>)
        }
      : createEmptyInvoiceSlotDraft();
  const rawSnapshot = payload.savedCapacitySnapshot;
  const savedSnapshot: SavedPaymentCapacitySnapshot | null =
    rawSnapshot && typeof rawSnapshot === "object" && !Array.isArray(rawSnapshot)
      ? (rawSnapshot as SavedPaymentCapacitySnapshot)
      : null;

  if (!projects.value.length) {
    try {
      projects.value = await fetchProjects();
    } catch {
      projects.value = [];
    }
  }

  contracts.value = [];
  createForm.contractOptionValue = "";
  clearContractSelectionState();

  if (savedProjectId) {
    const matchedProject = projects.value.find((project) => project.id === savedProjectId);
    if (!matchedProject) {
      createForm.projectId = projects.value[0]?.id ?? "";
      warnings.push("草稿原选项目已失效或当前账号无该项目的付款权限，请重新选择项目与合同");
    } else {
      createForm.projectId = matchedProject.id;
      loadingContracts.value = true;
      contractsLoadError.value = false;
      try {
        const [paymentContracts, capability] = await Promise.all([
          fetchPaymentContractOptions(matchedProject.id),
          fetchPaymentCreateCapability(matchedProject.id)
        ]);
        contracts.value = paymentContracts;
        paymentEntryDefinition.value = capability.businessEntry;
      } catch {
        contractsLoadError.value = true;
        warnings.push("恢复草稿时未能读取最新合同列表，请重新选择项目后重试");
      } finally {
        loadingContracts.value = false;
      }
    }
  } else {
    createForm.projectId = "";
  }

  if ((savedContractOptionValue || savedSnapshot?.contractId) && contracts.value.length > 0) {
    const matchedContract =
      findContractOption(contracts.value, savedContractOptionValue) ??
      (savedSnapshot?.contractId
        ? contracts.value.find((contract) => contract.contractId === savedSnapshot.contractId) ?? null
        : null);
    if (!matchedContract) {
      warnings.push("草稿原选合同已失效、变更版本或不再可发起付款，请重新选择合同并核对额度");
    } else {
      createForm.contractOptionValue = contractOptionValue(matchedContract);
      createForm.affiliateContractFactId = matchedContract.affiliateContractFactId ?? "";
      if (!matchedContract.canCreatePayment) {
        warnings.push(
          matchedContract.paymentUnavailableReason
            ? `草稿原选合同当前不可发起付款（${matchedContract.paymentUnavailableReason}），请核对后再提交`
            : "草稿原选合同当前不可发起付款，请核对后再提交"
        );
      }
      if (
        savedSnapshot?.contractVersionId &&
        matchedContract.contractVersionId &&
        savedSnapshot.contractVersionId !== matchedContract.contractVersionId
      ) {
        warnings.push("草稿所选合同已切换至新的生效版本，已按最新合同版本重新加载，请仔细核对条款与可申请额度");
      }
    }
  }

  if (selectedContract.value) {
    const validSource = availablePaymentSourceOptions.value.some(
      (option) => option.value === savedSourceType
    );
    if (validSource) {
      createForm.sourceType = savedSourceType;
    } else if (availablePaymentSourceOptions.value.length > 0) {
      createForm.sourceType = availablePaymentSourceOptions.value[0].value;
      if (savedSourceType) {
        warnings.push("草稿原选付款来源在当前合同状态下已不可用，已自动切换为当前可用来源，请复核");
      }
    }
  }

  createForm.code = savedCode || createForm.code;
  createForm.requestedAmountYuan = savedRequestedAmountYuan;
  createForm.paymentMatter = savedPaymentMatter;
  createForm.amountCalculationExplanation = savedAmountCalculationExplanation;

  if (selectedContract.value) {
    if (isAffiliateContractFact.value) {
      await loadAffiliatePaymentPreview({ preserveSelection: true });
      if (createForm.sourceType === "affiliate_settlement_fact") {
        const matchedFact = affiliatePaymentPreview.value?.settlementFacts.find(
          (item) => item.settlementFactId === savedAffiliateSettlementFactId
        );
        if (matchedFact) {
          createForm.affiliateSettlementFactId = matchedFact.settlementFactId;
        } else if (savedAffiliateSettlementFactId) {
          createForm.affiliateSettlementFactId =
            affiliatePaymentPreview.value?.settlementFacts[0]?.settlementFactId ?? "";
          warnings.push("草稿原选表外合同结算已不存在或状态变更，请重新核对结算及可付余额");
        }
      } else if (createForm.sourceType === "signed_settlement") {
        const latestAffSigned = affiliatePaymentPreview.value?.latestConfirmedSignedSettlement;
        createForm.signedSettlementId = latestAffSigned?.id ?? "";
        if (!latestAffSigned) {
          warnings.push("该表外合同当前暂无已确认的已签结算，请核对付款依据");
        }
      }
    } else if (createForm.sourceType === "settlement") {
      const matchedSettlement = findSettlementOption(
        selectedContract.value,
        savedSettlementOptionValue
      );
      if (!matchedSettlement || !matchedSettlement.canCreatePayment) {
        createForm.settlementOptionValue = "";
        if (savedSettlementOptionValue) {
          warnings.push("草稿原选结算单已失效、已付清或不再可发起付款，请重新选择结算单");
        }
      } else {
        createForm.settlementOptionValue = savedSettlementOptionValue;
      }
    } else if (createForm.sourceType === "signed_settlement") {
      await loadSignedSettlementBasis();
      if (!latestSignedSettlement.value) {
        warnings.push("该合同当前暂无已确认的已签结算，请先核对结算状态");
      } else if (
        savedSnapshot?.signedSettlementId &&
        latestSignedSettlement.value.id !== savedSnapshot.signedSettlementId
      ) {
        warnings.push("该合同已确认更新一期的已签结算，已自动切换为最新一期并重算可付额度，请复核");
      }
      if (signedSettlementBasis.value?.downstreamCapacity?.suspended) {
        warnings.push("该合同累计可付余额不足，已签结算付款当前已暂停，请复核");
      }
    } else if (
      (createForm.sourceType === "contract_due" || createForm.sourceType === "contract_advance") &&
      selectedContract.value.canCreatePayment
    ) {
      await loadContractPaymentPreview();
    }
  }

  const currentCap = getCurrentMaxRequestableCents();
  if (currentCap.known && currentCap.cents !== null) {
    if (
      typeof savedSnapshot?.maxRequestableCents === "string" &&
      savedSnapshot.maxRequestableCents !== currentCap.cents
    ) {
      warnings.push(
        `当前可申请额度已由 ${formatCents(savedSnapshot.maxRequestableCents)} 变更为 ${formatCents(currentCap.cents)}，请复核本次申请金额`
      );
    }
    if (savedRequestedAmountYuan.trim()) {
      try {
        const requestedCents = yuanTextToCentsText(savedRequestedAmountYuan.trim());
        if (BigInt(requestedCents) > BigInt(currentCap.cents)) {
          warnings.push(
            `草稿申请金额（${formatCents(requestedCents)}）已超过当前最新可申请额度（${formatCents(currentCap.cents)}），请调整后再提交`
          );
        }
      } catch {
        // Ignore unparseable partial amount input during draft restore.
      }
    }
    if (BigInt(currentCap.cents) <= 0n) {
      warnings.push("当前最新可申请额度已为 ¥0.00，请核对已付及在途占用后再操作");
    }
  }

  draftRecheckWarnings.value = warnings;
}

const formDraft = useServerFormDraft({
  formKey: "payment_request",
  schemaVersion: 1,
  enabled: draftEnabled,
  isSubmitting: createBusy,
  autoRestoreFromRoute: false,
  guardRouteLeave: false,
  guardBeforeUnload: false,
  getSnapshot: () => ({
    title: buildPaymentDraftTitle(),
    amountText: buildPaymentDraftAmountText(),
    projectId: createForm.projectId || null,
    payload: {
      projectId: createForm.projectId,
      contractOptionValue: createForm.contractOptionValue,
      settlementOptionValue: createForm.settlementOptionValue,
      signedSettlementId: createForm.signedSettlementId,
      affiliateContractFactId: createForm.affiliateContractFactId,
      affiliateSettlementFactId: createForm.affiliateSettlementFactId,
      paymentTermsStageId: createForm.paymentTermsStageId,
      paymentMatter: createForm.paymentMatter,
      amountCalculationExplanation: createForm.amountCalculationExplanation,
      sourceType: createForm.sourceType,
      code: createForm.code,
      requestedAmountYuan: createForm.requestedAmountYuan,
      invoiceSlotDraft: { ...invoiceSlotDraft.value },
      savedCapacitySnapshot: captureCurrentCapacitySnapshot()
    },
    attachments: []
  }),
  applyDraft: applyPaymentDraft
});

async function handleResumeDraft(summary: UserFormDraftSummary) {
  if (summary.id === formDraft.draftId.value) return;
  if (formDraft.hasUnsavedChanges.value) {
    const allow = await formDraft.requestLeaveGuard();
    if (!allow) return;
  }
  await formDraft.restoreFromDraftId(summary.id);
}

async function resetCreateFormForNextEntry() {
  const preservedProjectId = createForm.projectId;
  clearPaymentPreview();
  signedSettlementBasisGeneration += 1;
  signedSettlementBasis.value = null;
  signedSettlementBasisError.value = "";
  affiliatePreviewGeneration += 1;
  affiliatePaymentPreview.value = null;
  affiliatePreviewError.value = "";
  createForm.projectId = preservedProjectId;
  createForm.contractOptionValue = "";
  createForm.settlementOptionValue = "";
  createForm.signedSettlementId = "";
  createForm.affiliateContractFactId = "";
  createForm.affiliateSettlementFactId = "";
  createForm.paymentTermsStageId = "";
  createForm.paymentMatter = "";
  createForm.amountCalculationExplanation = "";
  createForm.sourceType = "contract_due";
  createForm.code = `FK-${todayBeijingDate().slice(0, 4)}-${String(Date.now()).slice(-4)}`;
  createForm.requestedAmountYuan = "";
  invoiceSlotDraft.value = createEmptyInvoiceSlotDraft();
  draftRecheckWarnings.value = [];
  message.value = "";
  await nextTick();
}

async function handleSaveDraftAndStartNext() {
  if (createBusy.value || formDraft.status.value === "conflict") return;
  const result = await formDraft.saveDraftAndStartNext(resetCreateFormForNextEntry);
  if (result.outcome === "saved_and_reset" || result.outcome === "kept_and_reset") {
    refreshDraftListPanel();
  }
  notifySaveDraftAndStartNextResult(result, {
    errorMessage: formDraft.errorMessage.value
  });
}

useUnsavedChangesGuard({
  isDirty: () => formDraft.hasUnsavedChanges.value && !allowNavigation.value,
  confirmLeave: () => formDraft.requestLeaveGuard()
});
const submitDisabledReason = computed(() => {
  if (loadingProjects.value || loadingContracts.value || previewBusy.value) {
    return "业务来源仍在加载，请稍候。";
  }
  if (!createForm.projectId) return "请选择项目。";
  if (!selectedContract.value) return "请选择可付款合同。";
  if (!createForm.code.trim()) return "请填写付款编号。";
  if (contractPaymentRoute.value === "generic_direct" && createForm.sourceType === "settlement") {
    return "直接付款合同不办理结算，请按合同付款约定直接申请。";
  }
  if (contractPaymentRoute.value === "settlement_required" && createForm.sourceType === "contract_due") {
    return "该合同类型必须从已生效结算发起付款。";
  }
  if (
    contractPaymentRoute.value === "generic_direct" &&
    createForm.sourceType === "contract_due" &&
    visibleContractPaymentPreview.value &&
    !textAgreement.value && !resolvedDirectStage.value
  ) {
    return "当前合同暂无可用直接付款约定，请先核对合同条款。";
  }
  if (textAgreement.value && (!createForm.paymentMatter.trim() || !createForm.amountCalculationExplanation.trim())) {
    return "请填写付款事项和金额计算说明。";
  }
  if (resolvedDirectStage.value?.disabledReason) {
    return resolvedDirectStage.value.disabledReason;
  }
  if (createForm.sourceType === "affiliate_settlement_fact") {
    if (affiliatePreviewBusy.value) return "正在读取表外合同结算与余额，请稍候。";
    if (affiliatePreviewError.value) return "表外合同余额读取失败，请重新选择合同后重试。";
    if (!affiliatePaymentPreview.value) return "表外合同余额尚未读取完成。";
    if (!createForm.affiliateSettlementFactId) return "请选择表外合同已确认结算。";
    if (BigInt(affiliatePaymentPreview.value.remainingSettlementPayableCents) <= 0n) {
      return "当前表外合同累计已确认结算的可付余额为 0，暂不可继续申请。";
    }
  }
  if (createForm.sourceType === "affiliate_direct_payment") {
    if (affiliatePreviewBusy.value) return "正在读取表外合同直接付款额度，请稍候。";
    if (affiliatePreviewError.value) return "表外合同额度读取失败，请重新选择合同后重试。";
    if (!affiliatePaymentPreview.value) return "表外合同额度尚未读取完成。";
    if (!createForm.paymentMatter.trim() || !createForm.amountCalculationExplanation.trim()) {
      return "请填写付款事项和金额计算说明。";
    }
    if (
      affiliatePaymentPreview.value.remainingDirectPaymentCents !== null &&
      BigInt(affiliatePaymentPreview.value.remainingDirectPaymentCents) <= 0n
    ) {
      return "当前表外直接付款合同已无剩余可申请额度。";
    }
  }
  if (createForm.sourceType === "settlement" && !selectedSettlement.value) return "请选择可付款结算单。";
  if (createForm.sourceType === "signed_settlement") {
    if (isAffiliateContractFact.value) {
      if (affiliatePreviewBusy.value) return "正在读取表外合同已签结算依据，请稍候。";
      if (affiliatePreviewError.value) return "表外合同已签结算依据读取失败，请刷新后重试。";
      if (!affiliatePaymentPreview.value?.latestConfirmedSignedSettlement) {
        return "该表外合同暂无已确认的已签结算，请切换表外结算或先完成结算复核。";
      }
    } else {
      if (signedSettlementBasisBusy.value) return "正在读取最近确认的已签结算，请稍候。";
      if (signedSettlementBasisError.value) return "已签结算依据读取失败，请刷新后重试。";
      if (!latestSignedSettlement.value) {
        return "该合同暂无已确认的已签结算，请先在结算工作台完成主管复核。";
      }
    }
  }
  if (createForm.sourceType === "contract_due" && !visibleContractPaymentPreview.value) {
    return contractPaymentRoute.value === "generic_direct"
      ? "请先核对合同付款约定和可申请金额。" : "请先校验可付款额度，确认当前可申请金额。";
  }
  if (createForm.sourceType === "contract_advance") {
    if (!visibleContractPaymentPreview.value) {
      return "请先核对合同预付款额度与付款约定。";
    }
    if (!createForm.paymentMatter.trim() || !createForm.amountCalculationExplanation.trim()) {
      return "请填写付款事项和金额计算说明。";
    }
    if (liveAdvanceEvaluation.value?.exceedsContractLimit && liveAdvanceEvaluation.value.limitErrorMessage) {
      return liveAdvanceEvaluation.value.limitErrorMessage;
    }
  }
  try {
    const requestedCentsText = yuanTextToCentsText(createForm.requestedAmountYuan);
    if (requestedCentsText === "0") return "申请金额必须大于 0。";
    const cap = getCurrentMaxRequestableCents();
    if (cap.known && cap.cents !== null && BigInt(cap.cents) >= 0n) {
      if (BigInt(requestedCentsText) > BigInt(cap.cents)) {
        return `申请金额（${formatCents(requestedCentsText)}）超过当前可申请额度（${formatCents(cap.cents)}），请调整申请金额后再提交。`;
      }
    }
  } catch {
    return "申请金额必须是非负数字，最多保留两位小数。";
  }
  return "";
});
const agreementTextForInvoiceCheck = computed(() =>
  [
    textAgreement.value?.agreementText ?? "",
    signedSettlementBasis.value?.paymentAgreementText ?? "",
    visibleContractPaymentPreview.value?.paymentAgreementText ?? ""
  ]
    .filter(Boolean)
    .join("；")
);
const structuredRequiresInvoiceFlag = computed<boolean | null>(() => {
  if (contractPaymentRoute.value === "generic_direct" && resolvedDirectStage.value) {
    return resolvedDirectStage.value.requiresInvoice;
  }
  const rows =
    visibleContractPaymentPreview.value?.sections.flatMap((section) => section.rows) ?? [];
  if (rows.length > 0 && rows.every((row) => row.invoiceRequirement === "不要求发票")) {
    return false;
  }
  if (rows.some((row) => row.invoiceRequirement === "需提供发票")) {
    return true;
  }
  return null;
});
const confirmationItems = computed<PaymentConfirmationSummaryItem[]>(() => {
  const preview = visibleContractPaymentPreview.value;
  const settlement = selectedSettlement.value;
  const sourceText = paymentSourceText();
  const invoiceRequirements = [...new Set(
    preview?.sections.flatMap((section) => section.rows.map((row) => row.invoiceRequirement).filter(Boolean)) ?? []
  )].join("、");
  const directStageCapacity = contractPaymentRoute.value === "generic_direct"
    ? resolvedDirectStage.value?.maxRequestableCents
    : undefined;
  const directStageInvoiceInfo = contractPaymentRoute.value === "generic_direct" && resolvedDirectStage.value
    ? resolveInvoiceRequirementLabel(
        resolvedDirectStage.value.requiresInvoice ? "需提供发票" : "不要求发票",
        agreementTextForInvoiceCheck.value
      )
    : null;
  const resolvedListInvoiceInfo = invoiceRequirements
    ? resolveInvoiceRequirementLabel(invoiceRequirements, agreementTextForInvoiceCheck.value)
    : resolveInvoiceRequirementLabel("", agreementTextForInvoiceCheck.value);
  const effectiveInvoiceText = directStageInvoiceInfo?.label || resolvedListInvoiceInfo.label;
  const signedCapacity = createForm.sourceType === "signed_settlement" && !isAffiliateContractFact.value
    ? signedSettlementBasis.value?.downstreamCapacity ?? null
    : null;
  const affiliatePreview = isAffiliateContractFact.value ? affiliatePaymentPreview.value : null;
  const affiliateRemainingCents = affiliatePreview
    ? createForm.sourceType === "affiliate_direct_payment"
      ? affiliatePreview.remainingDirectPaymentCents
      : affiliatePreview.remainingSettlementPayableCents
    : undefined;

  return [
    { label: "收款方", value: selectedContract.value?.counterparty ?? "" },
    ...(isAffiliatePayment.value
      ? [
          {
            label: "付款执行方式",
            value: "施工企业直接付款需求（由施工企业对外支付，非我方出纳出款）"
          }
        ]
      : []),
    { label: "银行账号", value: "待出纳核对" },
    { label: "开户行", value: "待出纳核对" },
    { label: "项目", value: preview?.contract.projectName ?? selectedProject.value?.name ?? "" },
    { label: "合同/结算来源", value: sourceText },
    ...(textAgreement.value ? [
      { label: "付款依据", value: textAgreement.value.agreementText },
      { label: "付款事项", value: createForm.paymentMatter },
      { label: "金额计算说明", value: createForm.amountCalculationExplanation }
    ] : createForm.sourceType === "affiliate_direct_payment" ? [
      { label: "付款方式", value: paymentSourceLabel(createForm.sourceType) },
      { label: "付款事项", value: createForm.paymentMatter },
      { label: "金额计算说明", value: createForm.amountCalculationExplanation }
    ] : isContractAdvanceSource.value ? [
      { label: "付款方式", value: paymentSourceLabel(createForm.sourceType) },
      { label: "付款事项", value: createForm.paymentMatter },
      { label: "金额计算说明", value: createForm.amountCalculationExplanation },
      ...(liveAdvanceEvaluation.value?.cumulativePercentText
        ? [
            {
              label: "预付占比提醒",
              value: liveAdvanceEvaluation.value.exceedsThreshold
                ? `累计预付占比 ${liveAdvanceEvaluation.value.cumulativePercentText}（超 30% 重点关注）`
                : `累计预付占比 ${liveAdvanceEvaluation.value.cumulativePercentText}`
            }
          ]
        : [])
    ] : [{ label: "付款方式", value: paymentSourceLabel(createForm.sourceType) }]),
    ...(formatInvoiceSlotSummary(invoiceSlotDraft.value)
      ? [{ label: "发票辅助信息", value: formatInvoiceSlotSummary(invoiceSlotDraft.value) }]
      : []),
    {
      label: "可申请额度",
      value: affiliatePreview
        ? affiliateRemainingCents === null
          ? "无固定总价（按审批把关）"
          : formatCents(affiliateRemainingCents ?? "0")
        : directStageCapacity
        ? formatCents(directStageCapacity)
        : signedCapacity
        ? formatCents(signedCapacity.wholeCentLimit)
        : preview
        ? formatCents(preview.capacity.maxRequestableCents)
        : settlement
          ? formatCents(settlement.payableAmountCents)
          : "请先校验可付款额度"
    },
    ...(affiliatePreview &&
    createForm.sourceType !== "affiliate_direct_payment" &&
    hasPositiveCents(affiliatePreview.confirmedSignedRetentionWithheldCents)
      ? [
          {
            label: "扣留质保金",
            value: formatCents(affiliatePreview.confirmedSignedRetentionWithheldCents ?? "0")
          }
        ]
      : []),
    {
      label: contractPaymentRoute.value === "generic_direct" && !affiliatePreview ? "合同累计占用" : "已付金额",
      value: affiliatePreview
        ? formatAffiliateTotalPaid(affiliatePreview.actualPaidCents, affiliatePreview.proxyPaidCents)
        : contractPaymentRoute.value === "generic_direct" && preview
        ? formatCents(preview.genericContractCapacity.contractOccupiedCents)
        : signedCapacity
        ? `¥${signedCapacity.recordedPaidYuan}`
        : preview
        ? formatCents(preview.capacity.actualPaidCents)
        : settlement
          ? formatCents(settlement.paidAmountCents)
          : "请先校验可付款额度"
    },
    { label: "本次申请金额", value: formatInputAmount(createForm.requestedAmountYuan) },
    {
      label: "发票要求",
      value: effectiveInvoiceText ? `发票：${effectiveInvoiceText}` : "按合同与财务要求提供"
    },
    { label: "付款用途", value: paymentSourceLabel(createForm.sourceType) }
  ];
});

function formatCents(amountCents: string | null) {
  return formatCentsDisplay(amountCents, { emptyText: "无法计算余额" });
}

function hasPositiveCents(amountCents?: string | null): boolean {
  if (!amountCents) return false;
  try {
    return BigInt(amountCents.trim()) > 0n;
  } catch {
    return false;
  }
}

function formatAffiliateTotalPaid(actualPaidCents: string, proxyPaidCents?: string | null): string {
  if (!hasPositiveCents(proxyPaidCents)) {
    return formatCents(actualPaidCents);
  }
  try {
    const totalCents = BigInt(actualPaidCents.trim() || "0") + BigInt((proxyPaidCents ?? "0").trim() || "0");
    return `${formatCents(totalCents.toString())}（含已代付 ${formatCents(proxyPaidCents ?? "0")}）`;
  } catch {
    return formatCents(actualPaidCents);
  }
}

function formatInputAmount(value: string) {
  try {
    return formatCents(yuanTextToCentsText(value));
  } catch {
    return value.trim() ? "金额格式待修正" : "请输入申请金额";
  }
}

function paymentSourceLabel(sourceType: PaymentCreateSourceType) {
  return availablePaymentSourceOptions.value.find((option) => option.value === sourceType)?.label ??
    affiliatePaymentCreateSourceOptions.find((option) => option.value === sourceType)?.label ??
    paymentCreateSourceOptions.find((option) => option.value === sourceType)?.label ?? "";
}

function paymentSourceText() {
  const contract = selectedContract.value;
  if (!contract) return "";
  if (createForm.sourceType === "affiliate_settlement_fact") {
    const selectedAff = affiliatePaymentPreview.value?.settlementFacts.find(
      (item) => item.settlementFactId === createForm.affiliateSettlementFactId
    );
    return selectedAff
      ? `${contract.contractNo} / ${selectedAff.periodLabel} · 表外合同已确认结算`
      : `${contract.contractNo} · 表外合同已确认结算`;
  }
  if (createForm.sourceType === "affiliate_direct_payment") {
    return `${contract.contractNo} · 表外直接付款`;
  }
  if (createForm.sourceType === "settlement") {
    return selectedSettlement.value
      ? `${contract.contractNo} / ${selectedSettlement.value.settlementNo} · ${selectedSettlement.value.periodLabel}`
      : contract.contractNo;
  }
  if (createForm.sourceType === "signed_settlement") {
    if (isAffiliateContractFact.value) {
      const latestAffSigned = affiliatePaymentPreview.value?.latestConfirmedSignedSettlement;
      return latestAffSigned
        ? `${contract.contractNo} / ${latestAffSigned.number || "已签结算"} · 已签结算最近确认一期`
        : `${contract.contractNo} · 已签结算依据待读取`;
    }
    return latestSignedSettlement.value
      ? `${contract.contractNo} / ${latestSignedSettlement.value.number} · 已签结算最近确认一期`
      : `${contract.contractNo} · 已签结算依据待读取`;
  }
  return `${contract.contractNo} · ${paymentSourceLabel(createForm.sourceType)}`;
}

async function loadContractPaymentPreview() {
  previewGeneration += 1;
  const generation = previewGeneration;
  previewBusy.value = true;
  createForm.paymentTermsStageId = "";
  message.value = "";
  try {
    const contractVersionId = selectedContract.value?.contractVersionId;
    if (!contractVersionId || !selectedContract.value?.canCreatePayment) {
      throw new Error(selectedContract.value?.paymentUnavailableReason ?? "请选择可付款合同");
    }
    if (createForm.sourceType === "contract_advance") {
      if (contractPaymentRoute.value !== "settlement_required" || isAffiliatePayment.value) {
        throw new Error("当前合同不支持发起合同预付款");
      }
      const preview = await fetchContractPaymentApplication(contractVersionId, "contract_advance");
      if (generation !== previewGeneration) return;
      if (preview.paymentMode !== "contract_advance") {
        throw new Error("当前合同不支持发起合同预付款");
      }
      contractPaymentPreview.value = preview;
      previewContractVersionId.value = contractVersionId;
      return;
    }
    if (contractPaymentRoute.value !== "generic_direct") {
      throw new Error("该合同类型必须从已生效结算发起付款");
    }
    const preview = await fetchContractPaymentApplication(contractVersionId);
    if (generation !== previewGeneration) return;
    if (preview.paymentMode !== "generic_contract_stage" && preview.paymentMode !== "text_agreement") {
      throw new Error("该合同类型必须从已生效结算发起付款");
    }
    contractPaymentPreview.value = preview;
    previewContractVersionId.value = contractVersionId;
    // Stage 2 (issue 458): silently resolve the single historical stage for pre-Stage-1B
    // generic_contract rows without exposing any stage-picker UI.
    createForm.paymentTermsStageId =
      preview.paymentMode === "generic_contract_stage"
        ? (resolveDefaultDirectPaymentStage(preview)?.paymentTermsStageId ?? "")
        : "";
  } catch (error) {
    if (generation !== previewGeneration) return;
    contractPaymentPreview.value = null;
    previewContractVersionId.value = "";
    const reason = formatUnknownApiError(error, "未知错误");
    messageErrorSource.value = "preview";
    message.value = `可付款额度校验失败：${reason}。当前无法确认可申请金额，请核对合同状态和权限后重试。`;
    messageState.value = "error";
  } finally {
    if (generation === previewGeneration) {
      previewBusy.value = false;
    }
  }
}

function clearPaymentPreview() {
  previewGeneration += 1;
  contractPaymentPreview.value = null;
  previewContractVersionId.value = "";
  createForm.paymentTermsStageId = "";
}

function clearContractSelectionState(bypassConfirmOrEvent?: unknown) {
  const bypassConfirm = bypassConfirmOrEvent === true;
  if (
    !bypassConfirm &&
    editingPayment.value &&
    lastConfirmedEditContractOption &&
    createForm.contractOptionValue !== lastConfirmedEditContractOption
  ) {
    pendingBindingSwitch.value = { kind: "contract", value: createForm.contractOptionValue };
    createForm.contractOptionValue = lastConfirmedEditContractOption;
    bindingSwitchDialogVisible.value = true;
    return;
  }
  clearPaymentPreview();
  createForm.paymentMatter = "";
  createForm.amountCalculationExplanation = "";
  createForm.settlementOptionValue = "";
  createForm.affiliateContractFactId = selectedContract.value?.affiliateContractFactId ?? "";
  createForm.affiliateSettlementFactId = "";
  affiliatePaymentPreview.value = null;
  affiliatePreviewError.value = "";
  if (isAffiliateContractFact.value) {
    createForm.sourceType =
      contractPaymentRoute.value === "generic_direct"
        ? "affiliate_direct_payment"
        : "affiliate_settlement_fact";
    syncConfirmedEditBindings();
    void loadAffiliatePaymentPreview();
    return;
  }
  const hasPayableLegacySettlement = Boolean(
    selectedContract.value?.settlements.some((settlement) => settlement.canCreatePayment)
  );
  createForm.sourceType = contractPaymentRoute.value === "generic_direct"
    ? "contract_due"
    : contractPaymentRoute.value === "settlement_required" && !hasPayableLegacySettlement
      ? "signed_settlement"
      : "settlement";
  syncConfirmedEditBindings();
  void loadSignedSettlementBasis();
}

function clearSourceState(bypassConfirmOrEvent?: unknown) {
  const bypassConfirm = bypassConfirmOrEvent === true;
  if (
    !bypassConfirm &&
    editingPayment.value &&
    lastConfirmedEditSourceType &&
    createForm.sourceType !== lastConfirmedEditSourceType
  ) {
    pendingBindingSwitch.value = { kind: "source", value: createForm.sourceType };
    createForm.sourceType = lastConfirmedEditSourceType;
    bindingSwitchDialogVisible.value = true;
    return;
  }
  clearPaymentPreview();
  createForm.settlementOptionValue = "";
  createForm.paymentTermsStageId = "";
  syncConfirmedEditBindings();
  if (isAffiliateContractFact.value) {
    if (createForm.sourceType === "signed_settlement") {
      createForm.signedSettlementId =
        affiliatePaymentPreview.value?.latestConfirmedSignedSettlement?.id ?? "";
    }
    return;
  }
  if (createForm.sourceType === "contract_advance" && selectedContract.value?.canCreatePayment) {
    void loadContractPaymentPreview();
  }
  void loadSignedSettlementBasis();
}

async function loadAffiliatePaymentPreview(options: { preserveSelection?: boolean } = {}) {
  affiliatePreviewGeneration += 1;
  const generation = affiliatePreviewGeneration;
  affiliatePaymentPreview.value = null;
  affiliatePreviewError.value = "";
  affiliatePreviewBusy.value = false;
  if (!options.preserveSelection) {
    createForm.affiliateSettlementFactId = "";
    createForm.signedSettlementId = "";
  }
  const factId = selectedContract.value?.affiliateContractFactId;
  if (!isAffiliateContractFact.value || !createForm.projectId || !factId) return;
  affiliatePreviewBusy.value = true;
  try {
    const preview = await fetchAffiliateContractPaymentApplication(createForm.projectId, factId);
    if (generation !== affiliatePreviewGeneration) return;
    affiliatePaymentPreview.value = preview;
    if (!options.preserveSelection) {
      if (preview.isDirectPaymentContract) {
        createForm.sourceType = "affiliate_direct_payment";
      } else if (preview.settlementFacts.length > 0) {
        createForm.sourceType = "affiliate_settlement_fact";
        createForm.affiliateSettlementFactId = preview.settlementFacts[0].settlementFactId;
      } else if (preview.latestConfirmedSignedSettlement) {
        createForm.sourceType = "signed_settlement";
        createForm.signedSettlementId = preview.latestConfirmedSignedSettlement.id;
      }
    }
  } catch (error) {
    if (generation !== affiliatePreviewGeneration) return;
    affiliatePreviewError.value = formatUnknownApiError(error, "表外合同付款额度读取失败");
  } finally {
    if (generation === affiliatePreviewGeneration) {
      affiliatePreviewBusy.value = false;
    }
  }
}

async function loadSignedSettlementBasis() {
  signedSettlementBasisGeneration += 1;
  const generation = signedSettlementBasisGeneration;
  signedSettlementBasis.value = null;
  signedSettlementBasisError.value = "";
  signedSettlementBasisBusy.value = false;
  createForm.signedSettlementId = "";
  if (
    isAffiliateContractFact.value ||
    createForm.sourceType !== "signed_settlement" ||
    !createForm.projectId ||
    !selectedContract.value
  ) return;
  signedSettlementBasisBusy.value = true;
  try {
    const basis = await fetchSignedSettlementPaymentBasis(
      createForm.projectId,
      selectedContract.value.contractId
    );
    if (generation !== signedSettlementBasisGeneration) return;
    signedSettlementBasis.value = basis;
    createForm.signedSettlementId = basis.latestConfirmed?.id ?? "";
  } catch (error) {
    if (generation !== signedSettlementBasisGeneration) return;
    signedSettlementBasisError.value = formatUnknownApiError(
      error,
      "已签结算依据读取失败"
    );
  } finally {
    if (generation === signedSettlementBasisGeneration) {
      signedSettlementBasisBusy.value = false;
    }
  }
}

async function loadProjects() {
  loadingProjects.value = true;
  message.value = "";
  try {
    projects.value = await fetchProjects();
    const requestedProject = typeof route.query.project === "string"
      ? route.query.project.trim()
      : "";
    const matchedProject = projects.value.find((project) =>
      [project.id, project.code, project.name].includes(requestedProject)
    );
    if (requestedProject && !matchedProject) {
      pendingPreselectContract.value = "";
      message.value = "未找到目标项目或当前账号无该项目的付款权限，请从下方可选项目中重新选择。";
      messageState.value = "info";
    }
    createForm.projectId = matchedProject?.id ?? projects.value[0]?.id ?? "";
    if (createForm.projectId) await loadPaymentContracts();
  } catch (error) {
    const reason = formatUnknownApiError(error, "未知错误");
    messageErrorSource.value = "projects";
    message.value = `未能加载项目与合同：${reason}。请检查网络与账号项目权限后重试。`;
    messageState.value = "error";
  } finally {
    loadingProjects.value = false;
    formDraft.markBaseline();
  }
}

let paymentContractsSeq = 0;

async function loadPaymentContracts(bypassConfirmOrEvent?: unknown) {
  const bypassConfirm = bypassConfirmOrEvent === true;
  if (
    !bypassConfirm &&
    editingPayment.value &&
    lastConfirmedEditProjectId &&
    createForm.projectId !== lastConfirmedEditProjectId
  ) {
    pendingBindingSwitch.value = { kind: "project", value: createForm.projectId };
    createForm.projectId = lastConfirmedEditProjectId;
    bindingSwitchDialogVisible.value = true;
    return;
  }
  const reqSeq = ++paymentContractsSeq;
  contracts.value = [];
  contractsLoadError.value = false;
  createForm.contractOptionValue = "";
  clearContractSelectionState(true);
  const targetProjectId = createForm.projectId;
  if (!targetProjectId) {
    loadingContracts.value = false;
    return;
  }
  loadingContracts.value = true;
  message.value = "";
  try {
    const [paymentContracts, capability] = await Promise.all([
      fetchPaymentContractOptions(targetProjectId),
      fetchPaymentCreateCapability(targetProjectId)
    ]);
    if (reqSeq !== paymentContractsSeq || createForm.projectId !== targetProjectId) return;
    contracts.value = paymentContracts;
    paymentEntryDefinition.value = capability.businessEntry;
    const requestedContract = pendingPreselectContract.value;
    pendingPreselectContract.value = "";
    if (requestedContract) {
      const matchedContract = findPreselectedPaymentContract(paymentContracts, requestedContract);
      if (matchedContract?.canCreatePayment) {
        createForm.contractOptionValue = contractOptionValue(matchedContract);
        clearContractSelectionState();
      } else if (matchedContract) {
        message.value =
          matchedContract.paymentUnavailableReason ??
          "当前合同暂不可发起付款，请核对合同状态或选择其他可付款合同。";
        messageState.value = "info";
      }
    }
  } catch (error) {
    if (reqSeq !== paymentContractsSeq) return;
    contractsLoadError.value = true;
    const reason = formatUnknownApiError(error, "未知错误");
    messageErrorSource.value = "contracts";
    message.value = `未能加载项目合同：${reason}。请确认项目权限后重试。`;
    messageState.value = "error";
  } finally {
    if (reqSeq === paymentContractsSeq) {
      loadingContracts.value = false;
    }
  }
}

function paymentEntryFieldLabel(key: string, fallback: string) {
  return paymentEntryDefinition.value?.definition.fields.find((field) => field.key === key)?.label ?? fallback;
}

async function createPaymentRequestWithCapability(
  projectId: string,
  payload: Parameters<typeof createPaymentRequest>[0]
) {
  const capability = await fetchPaymentCreateCapability(projectId);
  const matchesRequestedProject = capability.projectId === projectId;
  if (!matchesRequestedProject) throw new Error("付款项目已变化，请刷新工作台后重试");
  const operationAllowed = capability.availableActions.includes("create_payment");
  if (!operationAllowed) throw new Error("当前用户不能在该项目新建付款申请");
  return createPaymentRequest(payload);
}

async function submitCreatePayment() {
  if (submitDisabledReason.value) return;
  if (isContractAdvanceSource.value && liveAdvanceEvaluation.value?.exceedsThreshold) {
    advanceWarningDialogVisible.value = true;
    return;
  }
  await executeCreatePayment();
}

async function confirmAdvanceWarningSubmit() {
  advanceWarningDialogVisible.value = false;
  await executeCreatePayment();
}

let lastConfirmedEditProjectId = "";
let lastConfirmedEditContractOption = "";
let lastConfirmedEditSourceType: PaymentCreateSourceType = "contract_due";

function syncConfirmedEditBindings() {
  lastConfirmedEditProjectId = createForm.projectId;
  lastConfirmedEditContractOption = createForm.contractOptionValue;
  lastConfirmedEditSourceType = createForm.sourceType;
}

function cancelPendingBindingSwitch() {
  bindingSwitchDialogVisible.value = false;
  pendingBindingSwitch.value = null;
}

function confirmPendingBindingSwitch() {
  const pending = pendingBindingSwitch.value;
  bindingSwitchDialogVisible.value = false;
  pendingBindingSwitch.value = null;
  if (!pending) return;
  if (pending.kind === "project") {
    createForm.projectId = pending.value;
    syncConfirmedEditBindings();
    void loadPaymentContracts(true);
  } else if (pending.kind === "contract") {
    createForm.contractOptionValue = pending.value;
    clearContractSelectionState(true);
  } else if (pending.kind === "source") {
    createForm.sourceType = pending.value as PaymentCreateSourceType;
    clearSourceState(true);
  }
}

async function loadEditingPaymentContext(paymentId: string) {
  try {
    const detail = await fetchPaymentDetail(paymentId);
    const rev = detail.revisionSubmissionContext as
      | (NonNullable<typeof detail.revisionSubmissionContext> & {
          projectId?: string;
          sourceType?: PaymentCreateSourceType;
          paymentSubjectType?: "our_company" | "affiliate";
          contractId?: string | null;
          contractVersionId?: string | null;
          paymentTermsVersionId?: string | null;
          paymentTermsStageId?: string | null;
          settlementId?: string | null;
          signedSettlementId?: string | null;
          affiliateContractFactId?: string | null;
          affiliateSettlementFactId?: string | null;
          contractDueBasis?: string | null;
        })
      | undefined;
    if (!rev) {
      message.value = "该付款申请当前不在可编辑草稿或退回修订状态，请返回详情核对。";
      messageState.value = "info";
      return;
    }
    const displayCode =
      (detail as { code?: string }).code ?? detail.title ?? detail.id;
    editingPayment.value = {
      id: detail.id,
      code: displayCode,
      expectedUpdatedAt: rev.expectedUpdatedAt
    };
    createForm.code = displayCode;
    if (rev.projectId) {
      createForm.projectId = rev.projectId;
      await loadPaymentContracts(true);
    }
    const matchedContract = contracts.value.find((item) => {
      if (rev.contractVersionId && item.contractVersionId === rev.contractVersionId) return true;
      if (rev.affiliateContractFactId && item.affiliateContractFactId === rev.affiliateContractFactId) return true;
      if (rev.contractId && item.contractId === rev.contractId) return true;
      return false;
    });
    if (matchedContract) {
      createForm.contractOptionValue = contractOptionValue(matchedContract);
      clearContractSelectionState(true);
      if (rev.sourceType) {
        createForm.sourceType = rev.sourceType;
      }
      if (rev.settlementId) {
        const matchedSettlement = matchedContract.settlements.find((s) => s.settlementId === rev.settlementId);
        if (matchedSettlement) {
          createForm.settlementOptionValue = matchedSettlement.settlementId;
        }
      }
      if (rev.signedSettlementId) {
        createForm.signedSettlementId = rev.signedSettlementId;
      }
      if (rev.paymentTermsStageId) {
        createForm.paymentTermsStageId = rev.paymentTermsStageId;
      }
      if (rev.affiliateContractFactId) {
        createForm.affiliateContractFactId = rev.affiliateContractFactId;
      }
      if (rev.affiliateSettlementFactId) {
        createForm.affiliateSettlementFactId = rev.affiliateSettlementFactId;
      }
      if (isAffiliateContractFact.value) {
        await loadAffiliatePaymentPreview({ preserveSelection: true });
      } else {
        await loadSignedSettlementBasis();
      }
    }
    createForm.requestedAmountYuan = centsTextToInputYuanText(rev.requestedAmountCents);
    createForm.paymentMatter = rev.paymentMatter ?? "";
    createForm.amountCalculationExplanation = rev.amountCalculationExplanation ?? "";
    syncConfirmedEditBindings();
  } catch (error) {
    message.value = formatUnknownApiError(error, "读取待编辑付款申请草稿失败");
    messageState.value = "error";
  }
}

function buildEditingPaymentMutationPayload() {
  if (!editingPayment.value) return null;
  const invoiceSummary = formatInvoiceSlotSummary(invoiceSlotDraft.value);
  const baseExplanation = createForm.amountCalculationExplanation.trim();
  const mergedExplanation =
    invoiceSummary && !baseExplanation.includes(invoiceSummary)
      ? [baseExplanation, invoiceSummary].filter(Boolean).join("；")
      : createForm.amountCalculationExplanation;
  const createPayload = buildPaymentCreatePayload(selectedContract.value, selectedSettlement.value, {
    ...createForm,
    amountCalculationExplanation: mergedExplanation,
    textAgreement: textAgreement.value ?? undefined
  });
  return {
    expectedUpdatedAt: editingPayment.value.expectedUpdatedAt,
    projectId: createForm.projectId,
    sourceType: createPayload.sourceType,
    paymentSubjectType: createPayload.paymentSubjectType,
    contractVersionId: createPayload.contractVersionId ?? null,
    paymentTermsVersionId: createPayload.paymentTermsVersionId ?? null,
    paymentTermsStageId: createPayload.paymentTermsStageId ?? null,
    settlementId: createPayload.settlementId ?? null,
    signedSettlementId: createPayload.signedSettlementId ?? null,
    affiliateContractFactId: createPayload.affiliateContractFactId ?? null,
    affiliateSettlementFactId: createPayload.affiliateSettlementFactId ?? null,
    expectedAgreementFingerprint: createPayload.expectedAgreementFingerprint,
    requestedAmountCents: createPayload.requestedAmountCents,
    paymentMatter: createPayload.paymentMatter,
    amountCalculationExplanation: createPayload.amountCalculationExplanation
  };
}

async function savePaymentDraftWithCapability(
  paymentId: string,
  body: Parameters<typeof savePaymentRequestDraft>[1]
) {
  const capability = await fetchPaymentActionCapability(paymentId);
  const matchesRequestedPayment = capability.paymentId === paymentId;
  if (!matchesRequestedPayment) throw new Error("付款申请已变化，请刷新工作台后重试");
  const operationAllowed = capability.availableActions.includes("revise_and_submit");
  if (!operationAllowed) throw new Error("当前用户不能编辑该付款申请草稿");
  return savePaymentRequestDraft(paymentId, body);
}

async function reviseAndSubmitPaymentWithCapability(
  paymentId: string,
  body: Parameters<typeof reviseAndSubmitPaymentRequest>[1]
) {
  const capability = await fetchPaymentActionCapability(paymentId);
  const matchesRequestedPayment = capability.paymentId === paymentId;
  if (!matchesRequestedPayment) throw new Error("付款申请已变化，请刷新工作台后重试");
  const operationAllowed = capability.availableActions.includes("revise_and_submit");
  if (!operationAllowed) throw new Error("当前用户不能修改并重新提交该付款申请");
  return reviseAndSubmitPaymentRequest(paymentId, body);
}

async function saveEditingPaymentDraft() {
  if (!editingPayment.value || submitDisabledReason.value || draftSaveBusy.value || createBusy.value) return;
  const payload = buildEditingPaymentMutationPayload();
  if (!payload) return;
  draftSaveBusy.value = true;
  message.value = "";
  try {
    await savePaymentDraftWithCapability(editingPayment.value.id, payload);
    const refreshed = await fetchPaymentDetail(editingPayment.value.id);
    if (refreshed.revisionSubmissionContext?.expectedUpdatedAt) {
      editingPayment.value = {
        ...editingPayment.value,
        expectedUpdatedAt: refreshed.revisionSubmissionContext.expectedUpdatedAt
      };
    }
    messageState.value = "success";
    message.value = "付款申请草稿已保存，可继续编辑或点击「保存并提交审批」。";
    await toastSuccess("付款申请草稿已保存");
  } catch (error) {
    const reason = formatUnknownApiError(error, "未知错误");
    messageErrorSource.value = "submit";
    message.value = `付款申请草稿未保存：${reason}。已保留本页填写内容，请修正后重试。`;
    messageState.value = "error";
  } finally {
    draftSaveBusy.value = false;
  }
}

async function executeCreatePayment() {
  if (submitDisabledReason.value) return;
  createBusy.value = true;
  message.value = "";
  try {
    if (editingPayment.value) {
      const payload = buildEditingPaymentMutationPayload();
      if (!payload) return;
      const revised = await reviseAndSubmitPaymentWithCapability(editingPayment.value.id, payload);
      allowNavigation.value = true;
      await toastSuccess(`付款申请已修改并重新提交审批；${APPROVAL_SUBMIT_SMS_DIGEST_HINT}`);
      await router.push(`/付款管理/${revised.code}`);
      return;
    }
    const invoiceSummary = formatInvoiceSlotSummary(invoiceSlotDraft.value);
    const baseExplanation = createForm.amountCalculationExplanation.trim();
    const mergedExplanation =
      invoiceSummary && !baseExplanation.includes(invoiceSummary)
        ? [baseExplanation, invoiceSummary].filter(Boolean).join("；")
        : createForm.amountCalculationExplanation;
    const payment = await createPaymentRequestWithCapability(
      createForm.projectId,
      buildPaymentCreatePayload(selectedContract.value, selectedSettlement.value, {
        ...createForm,
        amountCalculationExplanation: mergedExplanation,
        textAgreement: textAgreement.value ?? undefined
      })
    );
    allowNavigation.value = true;
    await formDraft.consumeDraft();
    refreshDraftListPanel();
    await toastSuccess(`付款申请已创建，正在打开详情；${APPROVAL_SUBMIT_SMS_DIGEST_HINT}`);
    await router.push(`/付款管理/${payment.code}`);
  } catch (error) {
    const reason = formatUnknownApiError(error, "未知错误");
    messageErrorSource.value = "submit";
    message.value = editingPayment.value
      ? `付款申请重提失败：${reason}。已保留本页填写内容，请修正后再次提交。`
      : `付款申请未创建：${reason}。已保留本页填写内容，请修正后再次提交。`;
    messageState.value = "error";
  } finally {
    createBusy.value = false;
  }
}

function requestBackToLedger() {
  if (canOpenPaymentWorkbench.value) {
    void router.push("/付款工作台");
    return;
  }
  void router.push(canOpenPaymentLedger.value ? "/付款管理" : "/首页");
}

function goToTemporaryContractAdvances() {
  void router.push("/待补合同暂付款");
}

function goToSignedSettlementRegistration() {
  if (isAffiliateContractFact.value) {
    if (!canOpenAffiliateSettlementRegistration.value) return;
    void router.push(
      createForm.projectId
        ? { path: "/项目经营", query: { projectId: createForm.projectId } }
        : "/项目经营"
    );
    return;
  }
  if (!canOpenSignedSettlementRegistration.value) return;
  const query: Record<string, string> = {};
  if (createForm.projectId) {
    query.projectId = createForm.projectId;
  }
  const contractId = selectedContract.value?.contractId?.trim();
  if (contractId) {
    query.contractId = contractId;
  }
  void router.push(
    Object.keys(query).length > 0
      ? { path: "/结算工作台/已签登记", query }
      : "/结算工作台/已签登记"
  );
}

function goToSelectedContractDetail() {
  const contract = selectedContract.value;
  if (!contract || contract.contractSourceKind === "affiliate_contract_fact" || !contract.contractId) {
    return;
  }
  void router.push(`/合同管理/${encodeURIComponent(contract.contractId)}`);
}

watch(
  () => readSingleRouteQuery(route.query, "draftId"),
  (nextDraftId) => {
    if (!projectsInitialized.value || !draftEnabled.value || !nextDraftId) return;
    if (nextDraftId === formDraft.draftId.value) return;
    void formDraft.restoreFromDraftId(nextDraftId);
  }
);

onMounted(async () => {
  if (!canCreatePayment.value) return;
  await loadProjects();
  projectsInitialized.value = true;
  if (editPaymentId.value) {
    await loadEditingPaymentContext(editPaymentId.value);
    return;
  }
  const initialDraftId = readSingleRouteQuery(route.query, "draftId");
  if (initialDraftId && draftEnabled.value) {
    await formDraft.restoreFromDraftId(initialDraftId);
  } else {
    formDraft.markBaseline();
  }
});
</script>

<style scoped>
.payment-workbench-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-md);
  width: 100%;
  max-width: var(--jg-layout-form-max-width);
  margin-inline: auto;
  min-width: 0;
  color: var(--jg-color-text-primary);
}

.payment-confirmation-summary {
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
}

.payment-workbench-nav {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.payment-workbench-nav a {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: var(--jg-color-brand);
  text-decoration: none;
}

.payment-workbench-nav a:hover {
  text-decoration: underline;
}

.create-panel {
  min-width: 0;
  padding: var(--jg-space-lg);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.create-grid__section-heading {
  grid-column: 1 / -1;
  margin: var(--jg-space-sm) 0 0;
  padding-block-start: var(--jg-space-lg);
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
  font-size: var(--jg-font-size-section-title);
}

#create-payment-title,
#payment-request-fields,
#payment-request-review {
  scroll-margin-block-start: var(--jg-space-xl);
}

.section-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--jg-space-lg);
  margin-bottom: var(--jg-space-lg);
}

.section-heading > div {
  min-width: 0;
}

.payment-draft-bar,
.payment-draft-recheck-alert {
  margin-bottom: var(--jg-space-md);
}

.section-heading h2,
.section-heading p {
  margin: 0;
}

.section-heading h2 {
  font-size: var(--jg-font-size-section-title);
  line-height: var(--jg-line-height-title);
}

.section-heading p {
  margin-top: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.create-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--jg-space-lg);
}

.create-field {
  display: grid;
  align-content: start;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.create-field--wide {
  grid-column: span 2;
}

.create-field > span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-medium);
}

.create-field b {
  color: var(--jg-color-danger);
}

.create-field small {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  overflow-wrap: anywhere;
}

.preview-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-md);
  margin-top: var(--jg-space-lg);
}

.payment-route-alert {
  margin-top: var(--jg-space-lg);
}

.affiliate-payment-alert,
.no-payable-contracts-alert,
.settlement-blocked-alert {
  grid-column: 1 / -1;
}

.contract-payment-mode-strip { display: grid; grid-column: 1 / -1; gap: var(--jg-space-xs); padding: var(--jg-space-sm) var(--jg-space-md); border: var(--jg-border-width-base) solid var(--jg-color-border); border-radius: var(--jg-radius-panel); background: var(--jg-color-bg-muted); }
.contract-payment-mode-strip__head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--jg-space-xs) var(--jg-space-sm); }
.contract-payment-mode-strip__label, .contract-payment-mode-strip__facts, .contract-payment-mode-strip__summary { margin: 0; color: var(--jg-color-text-secondary); font-size: var(--jg-font-size-meta); }
.contract-payment-mode-strip__category { color: var(--jg-color-text-primary); font-size: var(--jg-font-size-body); }

.affiliate-settlement-radios {
  display: grid;
  gap: var(--jg-space-xs);
}

.direct-payment-basis {
  display: grid;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.signed-settlement-basis {
  display: grid;
  grid-column: 1 / -1;
  gap: var(--jg-space-sm);
  margin-top: var(--jg-space-lg);
  padding: var(--jg-space-md);
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.signed-settlement-basis p {
  margin: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.signed-settlement-basis__agreement {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.signed-settlement-basis span {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  overflow-wrap: anywhere;
}

.direct-payment-basis > div:first-child {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.direct-payment-basis strong,
.direct-payment-basis span,
.direct-payment-basis p {
  font-size: var(--jg-font-size-meta);
}

.direct-payment-basis p {
  margin: 0;
  color: var(--jg-color-text-secondary);
}

.preview-strip {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm) var(--jg-space-lg);
  min-width: 0;
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
}

.application-preview {
  display: grid;
  gap: var(--jg-space-md);
  margin-top: var(--jg-space-lg);
}

.capacity-explanation {
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  border: var(--jg-border-width-base) solid var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-muted);
}

.capacity-explanation-item {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 160px;
  padding: var(--jg-space-md);
  border-left: var(--jg-border-width-base) solid var(--jg-color-border);
}

.capacity-explanation__title {
  display: flex;
  align-items: center;
  padding: var(--jg-space-md);
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
}

.capacity-explanation-item strong,
.capacity-explanation-item span,
.capacity-explanation-item b {
  font-size: var(--jg-font-size-meta);
  line-height: var(--jg-line-height-title);
}

.capacity-explanation-item span {
  color: var(--jg-color-text-tertiary);
}

.capacity-explanation-item b {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  white-space: nowrap;
}

.create-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--jg-space-sm);
  padding: var(--jg-space-md) 0 0;
  border-top: var(--jg-border-width-base) solid var(--jg-color-border);
}

.create-actions > div {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  margin-right: auto;
}

.create-actions strong {
  font-size: var(--jg-font-size-body);
}

.create-actions span {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
}

.create-actions span.create-actions__blocked {
  color: var(--jg-color-danger);
  font-weight: var(--jg-font-weight-medium);
}

:deep(.t-button:focus-visible),
:deep(.t-input:focus-within),
:deep(.t-select:focus-within) {
  outline: var(--jg-border-width-accent) solid var(--jg-color-focus-outline);
  outline-offset: var(--jg-space-xs);
}

@container jg-page (max-width: 920px) {
  .create-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .create-field--wide {
    grid-column: span 2;
  }
}

@container jg-page (max-width: 580px) {
  .create-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .create-field--wide {
    grid-column: auto;
  }

  .create-actions {
    flex-wrap: wrap;
  }

  .create-actions > div {
    flex-basis: 100%;
  }
}

@media (max-width: 767px) {
  .section-heading {
    flex-direction: column;
    align-items: stretch;
    gap: var(--jg-space-sm);
  }

  .create-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .create-field--wide {
    grid-column: auto;
  }

  .create-actions {
    flex-wrap: wrap;
  }

  .create-actions > div {
    flex-basis: 100%;
  }
}
</style>
