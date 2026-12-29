<template>
  <JgLedgerCard
    class="classification-hub"
    :tabs="categoryTabs"
    :active-tab="selectedCategory"
    table-width-mode="wide"
    aria-label="合同分类总览与分口径小计"
    @tab-change="onCategoryChange"
  >
    <template #banners>
      <t-alert
        v-if="isSelectedProjectSelfOperated"
        theme="info"
        :close="false"
        message="自营总包项目仅办理表内合同，无表外/对上合同"
      />
      <div
        class="classification-hub__subtotals"
        role="group"
        aria-label="分口径独立小计（对上与业主主合同不并入下游总额）"
      >
        <t-button
          variant="outline"
          class="subtotal-card"
          :class="{ 'is-active': selectedCategory === 'inside' }"
          :aria-pressed="selectedCategory === 'inside'"
          data-subtotal-category="inside"
          @click="emit('update:selectedCategory', 'inside')"
        >
          <span class="subtotal-card__body">
            <span class="subtotal-card__title">表内合同（我方与下游）</span>
            <strong class="subtotal-card__value">{{ insideCount }} 份</strong>
            <span class="subtotal-card__meta">
              {{ insideKnownAmountText ? `已生效固定额 ${insideKnownAmountText}` : "以正式台账为准" }}
            </span>
          </span>
        </t-button>

        <t-button
          v-if="!isSelectedProjectSelfOperated"
          variant="outline"
          class="subtotal-card"
          :class="{ 'is-active': selectedCategory === 'outside' }"
          :aria-pressed="selectedCategory === 'outside'"
          data-subtotal-category="outside"
          @click="emit('update:selectedCategory', 'outside')"
        >
          <span class="subtotal-card__body">
            <span class="subtotal-card__title">表外合同（施工企业与下游）</span>
            <strong class="subtotal-card__value">{{ outsideRows.length }} 份</strong>
            <span class="subtotal-card__meta">
              {{ outsideKnownAmountText }} · 审批/归档中 {{ outsidePendingCount }} 份
            </span>
          </span>
        </t-button>

        <t-button
          v-if="!isSelectedProjectSelfOperated"
          variant="outline"
          class="subtotal-card"
          :class="{ 'is-active': selectedCategory === 'upward' }"
          :aria-pressed="selectedCategory === 'upward'"
          data-subtotal-category="upward"
          @click="emit('update:selectedCategory', 'upward')"
        >
          <span class="subtotal-card__body">
            <span class="subtotal-card__title">对上合同（施工企业与我方）</span>
            <strong class="subtotal-card__value">{{ upwardRows.length }} 份</strong>
            <span class="subtotal-card__meta">
              单独小计 {{ upwardKnownAmountText }}（不并入下游总额）
            </span>
          </span>
        </t-button>

        <t-button
          variant="outline"
          class="subtotal-card"
          :class="{ 'is-active': selectedCategory === 'owner' }"
          :aria-pressed="selectedCategory === 'owner'"
          data-subtotal-category="owner"
          @click="emit('update:selectedCategory', 'owner')"
        >
          <span class="subtotal-card__body">
            <span class="subtotal-card__title">业主主合同（业主与施工企业）</span>
            <strong class="subtotal-card__value">{{ scopedOwnerContracts.length }} 份</strong>
            <span class="subtotal-card__meta">
              有效总包额 {{ ownerEffectiveTotalText }}（下游超额预警基准）
            </span>
          </span>
        </t-button>
      </div>

      <BusinessFeedback
        v-if="loadError"
        state="error"
        title="跨分类合同汇总暂不可用"
        :description="loadError"
        action-label="重新加载"
        @action="loadAll"
      />

      <div
        v-if="selectedCategory === 'all'"
        class="classification-hub__toolbar"
      >
        <p class="classification-hub__hint">
          {{
            isSelectedProjectSelfOperated
              ? "当前展示该项目全部 2 类合同（表内合同、业主主合同）；下方仍可按表内合同生命周期继续筛选与办理。"
              : "当前汇总展示全部 4 类合同（表内合同、表外合同、对上合同、业主主合同）；下方同步保留表内合同完整生命周期台账。"
          }}
        </p>
      </div>

      <div
        v-else-if="selectedCategory === 'inside'"
        class="classification-hub__toolbar"
      >
        <p class="classification-hub__hint">
          表内合同为我方公司（甲方）与下游单位（乙方）签约；未签合同走新建送审，老项目已有历史结/付款合同走历史接管。
        </p>
        <div
          v-if="canManageContracts"
          class="classification-hub__actions"
        >
          <JgBusinessRecordLink
            to="/合同工作台/新建"
            appearance="button-primary"
            size="medium"
            label="新建表内合同（送审）"
          />
          <JgBusinessRecordLink
            :to="{ path: '/历史合同接管', query: { relationship: 'in_ledger' } }"
            appearance="button-outline"
            size="medium"
            label="表内历史合同接管"
          />
        </div>
      </div>

      <div
        v-else-if="selectedCategory === 'outside'"
        class="classification-hub__toolbar"
      >
        <p class="classification-hub__hint">
          表外合同汇总了新签送审、已签补录及历史接管的施工企业对下游合同；已生效合同可直接发起施工企业付款需求。
        </p>
        <div
          v-if="canManageContracts && !isSelectedProjectSelfOperated"
          class="classification-hub__actions"
        >
          <JgBusinessRecordLink
            :to="{ path: '/合同工作台/表外对上新建', query: { type: 'outside' } }"
            appearance="button-primary"
            size="medium"
            label="新建表外合同（送审）"
          />
          <t-button
            size="medium"
            variant="outline"
            @click="emit('quick-record', 'outside')"
          >
            补录已签表外合同
          </t-button>
          <JgBusinessRecordLink
            :to="{ path: '/历史合同接管', query: { relationship: 'affiliate' } }"
            appearance="button-outline"
            size="medium"
            label="表外历史合同接管"
          />
        </div>
      </div>

      <div
        v-else-if="selectedCategory === 'upward'"
        class="classification-hub__toolbar"
      >
        <p class="classification-hub__hint">
          对上合同为施工企业（甲方）与我方参与公司（乙方）之间的内部往来依据，仅作本类单独小计，不计入项目合并下游合同额及项目成本。
        </p>
        <div
          v-if="canManageContracts && !isSelectedProjectSelfOperated"
          class="classification-hub__actions"
        >
          <JgBusinessRecordLink
            :to="{ path: '/合同工作台/表外对上新建', query: { type: 'upward' } }"
            appearance="button-primary"
            size="medium"
            label="新建对上合同（送审）"
          />
          <t-button
            size="medium"
            variant="outline"
            @click="emit('quick-record', 'upward')"
          >
            补录已签对上合同
          </t-button>
          <JgBusinessRecordLink
            :to="{ path: '/历史合同接管', query: { relationship: 'upward' } }"
            appearance="button-outline"
            size="medium"
            label="对上历史合同接管"
          />
        </div>
      </div>

      <div
        v-else-if="selectedCategory === 'owner'"
        class="classification-hub__toolbar"
      >
        <p class="classification-hub__hint">
          业主主合同为业主单位（甲方）与施工企业（乙方）之间的总包主合同；确认生效后用于项目下游合同总额超额风险校核，不并入下游分包总额。
        </p>
        <div
          v-if="canManageContracts"
          class="classification-hub__actions"
        >
          <t-button
            size="medium"
            theme="primary"
            @click="emit('quick-record', 'owner')"
          >
            登记业主主合同
          </t-button>
        </div>
      </div>
    </template>

    <template
      v-if="showHubTable"
      #toolbar
    >
      <JgFilterBar
        v-model:keyword="hubFilters.keyword"
        v-model:expanded="showMoreHubFilters"
        filter-mode="client-all"
        embedded
        mobile-drawer
        mobile-drawer-title="筛选分类合同"
        :mobile-result-count="activeHubResultCount"
        :mobile-active-filter-count="mobileHubActiveFilterCount"
        keyword-placeholder="搜索合同编号、名称、项目或甲乙方"
        keyword-aria-label="搜索分类合同编号、名称、项目或甲乙方"
        :active-filter-count="activeHubAdvancedCount"
        :active-chips="activeHubChips"
        :has-active-filters="hasActiveHubFilters"
        :show-reset="true"
        @reset="resetHubFilters"
        @remove-chip="removeHubChip"
      >
        <template #primary>
          <div
            v-if="selectedCategory === 'all'"
            class="classification-hub__filter-select"
          >
            <t-select
              v-model="hubFilters.categoryKey"
              :options="hubCategoryOptions"
              size="medium"
              clearable
              placeholder="全部分类"
              aria-label="按合同分类筛选"
            />
          </div>
          <div
            v-if="!activeProjectId"
            class="classification-hub__filter-select"
          >
            <t-select
              v-model="hubFilters.projectName"
              :options="hubProjectOptions"
              size="medium"
              filterable
              clearable
              placeholder="全部项目"
              aria-label="按所属项目筛选"
            />
          </div>
          <div class="classification-hub__filter-select">
            <t-select
              v-model="hubFilters.statusLabel"
              :options="hubStatusOptions"
              size="medium"
              clearable
              placeholder="全部状态"
              aria-label="按当前状态筛选"
            />
          </div>
          <t-space
            v-if="selectedCategory !== 'owner'"
            size="small"
            class="classification-hub__quick-chips"
            role="group"
            aria-label="办理状态快捷筛选"
          >
            <t-button
              v-for="label in HUB_POST_APPROVAL_QUICK_LABELS"
              :key="label"
              size="small"
              :variant="hubFilters.statusLabel === label ? 'base' : 'outline'"
              :theme="hubFilters.statusLabel === label ? 'primary' : 'default'"
              @click="toggleHubStatusQuickFilter(label)"
            >
              {{ label }}
            </t-button>
          </t-space>
        </template>
        <template
          v-if="selectedCategory === 'outside' || selectedCategory === 'upward'"
          #advanced
        >
          <div class="classification-hub__advanced-field">
            <span class="classification-hub__advanced-label">合同来源</span>
            <t-select
              v-model="hubFilters.sourceKey"
              :options="hubSourceOptions"
              size="medium"
              clearable
              placeholder="全部来源"
              aria-label="按合同来源筛选"
            />
          </div>
        </template>
      </JgFilterBar>
    </template>

    <template v-if="selectedCategory === 'all'">
      <div
        v-if="isCompact"
        class="jg-mobile-record-list classification-hub__mobile-list"
        :aria-busy="loading"
      >
        <t-empty
          v-if="!sortedAllCategoryRows.length && !loading"
          description="当前条件下暂无分类合同记录"
        />
        <JgMobileRecordCard
          v-for="row in sortedAllCategoryRows"
          :key="row.rowKey"
          :title="row.contractName || row.reference || '未命名合同'"
          :code="row.reference || '—'"
          :subtitle="`${row.categoryLabel} · ${row.projectName || '—'}`"
          :status-label="row.statusLabel"
          :status-tone="row.statusTone"
          :amount="row.amountText"
          :parties="{ payerLabel: '甲方', payerName: row.partyA || '—', payeeLabel: '乙方', payeeName: row.partyB || '—' }"
          :footer-meta="[row.initiatorName, formatBeijingDateTime(row.createdAt)].filter(Boolean).join(' · ')"
        >
          <template #actions>
            <JgBusinessRecordLink
              :new-tab="true"
              :to="row.detailTo"
              appearance="button-primary"
              size="small"
              :label="row.detailActionLabel"
            />
            <JgBusinessRecordLink
              v-if="row.canInitiatePayment"
              :to="{ path: '/付款工作台', query: { project: row.projectId, contract: row.paymentContractKey } }"
              appearance="button-outline"
              size="small"
              label="发起付款"
            />
          </template>
        </JgMobileRecordCard>
      </div>
      <JgLedgerTable
        v-else
        scroll-mode="viewport"
        row-key="rowKey"
        size="small"
        table-width-mode="wide"
        :preferences="allTablePrefs"
        :data="sortedAllCategoryRows"
        :loading="loading"
        empty="当前条件下暂无分类合同记录"
        @sort-change="handleHubSortChange('all', allTablePrefs)"
        @reset-preferences="lastHubSort.all = { ...HUB_DEFAULT_SORT }"
      >
        <template #categoryLabel="{ row }">
          <JgStatusTag
            :tone="row.categoryTone"
            :label="row.categoryLabel"
            :dot="false"
          />
        </template>
        <template #reference="{ row }">
          <JgBusinessRecordLink
            :new-tab="true"
            :to="row.detailTo"
            :label="row.reference || '—'"
            mono
          />
        </template>
        <template #initiatorName="{ row }">
          {{ row.initiatorName || "—" }}
        </template>
        <template #amountText="{ row }">
          <strong class="jg-money">{{ row.amountText }}</strong>
        </template>
        <template #createdAt="{ row }">
          {{ formatBeijingDateTime(row.createdAt) }}
        </template>
        <template #statusLabel="{ row }">
          <JgStatusTag
            :tone="row.statusTone"
            :label="row.statusLabel"
          />
        </template>
        <template #currentHandler="{ row }">
          <JgPendingHandlerCell
            :names="row.currentHandlerNames"
            :mode="row.currentHandlerMode"
            :subtitle="row.currentHandlerSubtitle"
            :my-approval-turn-state="row.myApprovalTurnState"
            :nodes-ahead-count="row.nodesAheadCount"
            :my-upcoming-node-name="row.myUpcomingNodeName"
          />
        </template>
        <template #operation="{ row }">
          <div class="classification-hub__row-actions">
            <JgBusinessRecordLink
              :new-tab="true"
              :to="row.detailTo"
              size="small"
              :label="row.detailActionLabel"
            />
            <JgBusinessRecordLink
              v-if="row.canInitiatePayment"
              :to="{ path: '/付款工作台', query: { project: row.projectId, contract: row.paymentContractKey } }"
              size="small"
              label="发起付款"
            />
          </div>
        </template>
      </JgLedgerTable>
    </template>

    <template v-else-if="selectedCategory === 'outside'">
      <div
        v-if="isCompact"
        class="jg-mobile-record-list classification-hub__mobile-list"
        :aria-busy="loading"
      >
        <t-empty
          v-if="!sortedOutsideRows.length && !loading"
          description="当前条件下暂无表外合同记录"
        />
        <JgMobileRecordCard
          v-for="row in sortedOutsideRows"
          :key="row.rowKey"
          :title="row.contractName || row.reference || '未命名合同'"
          :code="row.reference || '—'"
          :subtitle="`${row.sourceLabel} · ${row.projectName || '—'}`"
          :status-label="row.statusLabel"
          :status-tone="row.statusTone"
          :amount="row.amountText"
          :parties="{ payerLabel: '甲方（施工企业）', payerName: row.partyA || '—', payeeLabel: '乙方（下游单位）', payeeName: row.partyB || '—' }"
          :footer-meta="[row.initiatorName, formatBeijingDateTime(row.createdAt)].filter(Boolean).join(' · ')"
        >
          <template #actions>
            <JgBusinessRecordLink
              :new-tab="true"
              :to="row.detailPath"
              appearance="button-primary"
              size="small"
              :label="row.detailActionLabel"
            />
            <JgBusinessRecordLink
              v-if="row.canInitiatePayment"
              :to="{ path: '/付款工作台', query: { project: row.projectId, contract: row.paymentContractKey } }"
              appearance="button-outline"
              size="small"
              label="发起付款"
            />
          </template>
        </JgMobileRecordCard>
      </div>
      <JgLedgerTable
        v-else
        scroll-mode="viewport"
        row-key="rowKey"
        size="small"
        table-width-mode="wide"
        :preferences="outsideTablePrefs"
        :data="sortedOutsideRows"
        :loading="loading"
        empty="当前条件下暂无表外合同记录"
        @sort-change="handleHubSortChange('outside', outsideTablePrefs)"
        @reset-preferences="lastHubSort.outside = { ...HUB_DEFAULT_SORT }"
      >
        <template #sourceBadge="{ row }">
          <t-tag
            size="small"
            variant="light"
            :theme="sourceBadgeTheme(row.sourceKey)"
          >
            {{ row.sourceLabel }}
          </t-tag>
        </template>
        <template #reference="{ row }">
          <JgBusinessRecordLink
            :new-tab="true"
            :to="row.detailPath"
            :label="row.reference || '—'"
            mono
          />
        </template>
        <template #initiatorName="{ row }">
          {{ row.initiatorName || "—" }}
        </template>
        <template #amountText="{ row }">
          <strong class="jg-money">{{ row.amountText }}</strong>
        </template>
        <template #createdAt="{ row }">
          {{ formatBeijingDateTime(row.createdAt) }}
        </template>
        <template #statusLabel="{ row }">
          <t-tag
            size="small"
            variant="light"
            :theme="row.statusTone"
          >
            {{ row.statusLabel }}
          </t-tag>
        </template>
        <template #currentHandler="{ row }">
          <JgPendingHandlerCell
            :names="row.currentHandlerNames"
            :mode="row.currentHandlerMode"
            :subtitle="row.currentHandlerSubtitle"
            :my-approval-turn-state="row.myApprovalTurnState"
            :nodes-ahead-count="row.nodesAheadCount"
            :my-upcoming-node-name="row.myUpcomingNodeName"
          />
        </template>
        <template #operation="{ row }">
          <div class="classification-hub__row-actions">
            <JgBusinessRecordLink
              :new-tab="true"
              :to="row.detailPath"
              size="small"
              :label="row.detailActionLabel"
            />
            <JgBusinessRecordLink
              v-if="row.canInitiatePayment"
              :to="{ path: '/付款工作台', query: { project: row.projectId, contract: row.paymentContractKey } }"
              size="small"
              label="发起付款"
            />
          </div>
        </template>
      </JgLedgerTable>
    </template>

    <template v-else-if="selectedCategory === 'upward'">
      <div
        v-if="isCompact"
        class="jg-mobile-record-list classification-hub__mobile-list"
        :aria-busy="loading"
      >
        <t-empty
          v-if="!sortedUpwardRows.length && !loading"
          description="当前条件下暂无对上合同记录"
        />
        <JgMobileRecordCard
          v-for="row in sortedUpwardRows"
          :key="row.rowKey"
          :title="row.contractName || row.reference || '未命名合同'"
          :code="row.reference || '—'"
          :subtitle="`${row.sourceLabel} · ${row.projectName || '—'}`"
          :status-label="row.statusLabel"
          :status-tone="row.statusTone"
          :amount="row.amountText"
          :parties="{ payerLabel: '甲方（施工企业）', payerName: row.partyA || '—', payeeLabel: '乙方（我方公司）', payeeName: row.partyB || '—' }"
          :footer-meta="[row.initiatorName, formatBeijingDateTime(row.createdAt)].filter(Boolean).join(' · ')"
        >
          <template #actions>
            <JgBusinessRecordLink
              :new-tab="true"
              :to="row.detailPath"
              appearance="button-primary"
              size="small"
              :label="row.detailActionLabel"
            />
          </template>
        </JgMobileRecordCard>
      </div>
      <JgLedgerTable
        v-else
        scroll-mode="viewport"
        row-key="rowKey"
        size="small"
        table-width-mode="wide"
        :preferences="upwardTablePrefs"
        :data="sortedUpwardRows"
        :loading="loading"
        empty="当前条件下暂无对上合同记录"
        @sort-change="handleHubSortChange('upward', upwardTablePrefs)"
        @reset-preferences="lastHubSort.upward = { ...HUB_DEFAULT_SORT }"
      >
        <template #sourceBadge="{ row }">
          <t-tag
            size="small"
            variant="light"
            :theme="sourceBadgeTheme(row.sourceKey)"
          >
            {{ row.sourceLabel }}
          </t-tag>
        </template>
        <template #reference="{ row }">
          <JgBusinessRecordLink
            :new-tab="true"
            :to="row.detailPath"
            :label="row.reference || '—'"
            mono
          />
        </template>
        <template #initiatorName="{ row }">
          {{ row.initiatorName || "—" }}
        </template>
        <template #amountText="{ row }">
          <strong class="jg-money">{{ row.amountText }}</strong>
        </template>
        <template #createdAt="{ row }">
          {{ formatBeijingDateTime(row.createdAt) }}
        </template>
        <template #statusLabel="{ row }">
          <t-tag
            size="small"
            variant="light"
            :theme="row.statusTone"
          >
            {{ row.statusLabel }}
          </t-tag>
        </template>
        <template #currentHandler="{ row }">
          <JgPendingHandlerCell
            :names="row.currentHandlerNames"
            :mode="row.currentHandlerMode"
            :subtitle="row.currentHandlerSubtitle"
            :my-approval-turn-state="row.myApprovalTurnState"
            :nodes-ahead-count="row.nodesAheadCount"
            :my-upcoming-node-name="row.myUpcomingNodeName"
          />
        </template>
        <template #operation="{ row }">
          <JgBusinessRecordLink
            :new-tab="true"
            :to="row.detailPath"
            size="small"
            :label="row.detailActionLabel"
          />
        </template>
      </JgLedgerTable>
    </template>

    <template v-else-if="selectedCategory === 'owner'">
      <div
        v-if="isCompact"
        class="jg-mobile-record-list classification-hub__mobile-list"
        :aria-busy="loading"
      >
        <t-empty
          v-if="!sortedOwnerContracts.length && !loading"
          description="当前条件下暂无业主主合同记录"
        />
        <JgMobileRecordCard
          v-for="row in sortedOwnerContracts"
          :key="row.id"
          :title="row.contractName || row.contractCode || '未命名业主主合同'"
          :code="row.contractCode || '—'"
          :subtitle="row.projectName || '—'"
          :status-label="ownerStatusLabel(row.status)"
          :status-tone="ownerStatusTheme(row.status)"
          :amount="formatOwnerAmount(row)"
          :parties="{ payerLabel: '业主（甲方）', payerName: row.ownerName || '—', payeeLabel: '总包方（乙方）', payeeName: ownerContractorPartyName(row) }"
          :footer-meta="[row.recordedByName, `${row.supplements?.length ?? 0} 份补充协议`].filter(Boolean).join(' · ')"
        >
          <template #actions>
            <JgBusinessRecordLink
              :new-tab="true"
              :to="ownerContractRouteLocation(row)"
              appearance="button-outline"
              size="small"
              :label="canAccessSignedContractRecord ? '查看 / 补充协议' : '查看详情'"
            />
          </template>
        </JgMobileRecordCard>
      </div>
      <JgLedgerTable
        v-else
        scroll-mode="viewport"
        row-key="id"
        size="small"
        table-width-mode="wide"
        :preferences="ownerTablePrefs"
        :data="sortedOwnerContracts"
        :loading="loading"
        empty="当前条件下暂无业主主合同记录"
        @sort-change="handleHubSortChange('owner', ownerTablePrefs)"
        @reset-preferences="lastHubSort.owner = { ...HUB_DEFAULT_SORT }"
      >
        <template #contractCode="{ row }">
          <JgBusinessRecordLink
            :new-tab="true"
            :to="ownerContractRouteLocation(row)"
            :label="row.contractCode || '—'"
            mono
          />
        </template>
        <template #affiliateNameSnapshot="{ row }">
          {{ ownerContractorPartyName(row) }}
        </template>
        <template #recordedByName="{ row }">
          {{ row.recordedByName || "—" }}
        </template>
        <template #effectiveAmount="{ row }">
          <strong class="jg-money">{{ formatOwnerAmount(row) }}</strong>
        </template>
        <template #supplementsCount="{ row }">
          {{ (row.supplements?.length ?? 0) }} 份
        </template>
        <template #createdAt="{ row }">
          {{ formatBeijingDateTime(row.createdAt) }}
        </template>
        <template #status="{ row }">
          <t-tag
            size="small"
            variant="light"
            :theme="ownerStatusTheme(row.status)"
          >
            {{ ownerStatusLabel(row.status) }}
          </t-tag>
        </template>
        <template #operation="{ row }">
          <JgBusinessRecordLink
            :new-tab="true"
            :to="ownerContractRouteLocation(row)"
            size="small"
            :label="canAccessSignedContractRecord ? '查看 / 补充协议' : '查看详情'"
          />
        </template>
      </JgLedgerTable>
    </template>
  </JgLedgerCard>
</template>

<script setup lang="ts">
import {
  OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS,
  PROJECT_OVERVIEW_READ_ROLE_KEYS,
  hasNavigationEntryAccess,
  type ContractRelationshipLedger,
  type ContractRelationshipLedgerRow
} from "@jiangkong/shared-domain";
import type { TableRowData } from "tdesign-vue-next";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useAuthStore } from "../../../auth/auth.store";
import type { PersonalTableSort } from "../../../app/personal-table-preferences";
import {
  useTablePreferences,
  type JgLedgerColumnDefinition,
  type UseTablePreferencesReturn
} from "../../../app/use-table-preferences";
import BusinessFeedback from "../../../components/BusinessFeedback.vue";
import JgBusinessRecordLink from "../../../components/JgBusinessRecordLink.vue";
import JgFilterBar, { type JgFilterChip } from "../../../components/JgFilterBar.vue";
import JgLedgerCard from "../../../components/JgLedgerCard.vue";
import type { JgLedgerCardTab } from "../../../components/jg-ledger-card.config";
import JgLedgerTable from "../../../components/JgLedgerTable.vue";
import JgMobileRecordCard from "../../../components/JgMobileRecordCard.vue";
import JgPendingHandlerCell, {
  type ApprovalTurnState,
  type PendingHandlerMode
} from "../../../components/JgPendingHandlerCell.vue";
import type { ContractLifecycleLedgerRow } from "../../../api/core-flow-read.api";
import { fetchContractRelationshipLedger } from "../../../api/contract-relationship-ledger.api";
import {
  listExternalContractApplications,
  type ExternalContractApplicationListItem,
  type ExternalContractApplicationStatus
} from "../../../api/external-contract-application.api";
import {
  fetchVisibleOwnerContractsLedger,
  type ProjectOwnerContractItemReadModel
} from "../../../api/project-owner-contract.api";
import { fetchProjectOperatingProfile } from "../../../api/project-operating-profile.api";
import JgStatusTag from "../../../components/JgStatusTag.vue";
import { useCompactViewport } from "../../../composables/useCompactViewport";
import { formatBeijingDateTime } from "../../../lib/date-display";
import {
  LEDGER_PENDING_HANDLER_COLUMN_TITLE,
  formatLedgerStatusToken
} from "../../../lib/ledger-plain-text";
import {
  centsTextToYuanText,
  formatCentsDisplay,
  formatYuanDisplay,
  yuanTextToCentsText
} from "../../../lib/money";
import { contractVersionStatusLabel } from "../contract-labels";
import {
  contractPostApprovalActionLabel,
  historicalTakeoverOperationLabel,
  historicalTakeoverRouteForContractLedgerRow,
  resolveNextDefaultDescTableSort,
  type ContractLedgerRow
} from "../contract-list.config";

export type ContractWorkbenchCategory = "all" | "inside" | "outside" | "upward" | "owner";

type SourceKey = "approved_new_contract" | "post_sign_record" | "legacy_takeover";
type TagTone = "default" | "primary" | "warning" | "danger" | "success";

interface ClassifiedContractRow {
  rowKey: string;
  projectId: string;
  projectName: string;
  reference: string;
  contractName: string;
  partyA: string;
  partyB: string;
  initiatorName: string;
  createdAt: string;
  amountCents: string | null;
  amountText: string;
  sourceKey: SourceKey;
  sourceLabel: string;
  statusLabel: string;
  statusTone: TagTone;
  isPending: boolean;
  currentHandlerNames?: string[];
  currentHandlerMode?: PendingHandlerMode;
  currentHandlerSubtitle?: string | null;
  myApprovalTurnState?: ApprovalTurnState | null;
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  detailPath: string;
  detailActionLabel: string;
  canInitiatePayment: boolean;
  paymentContractKey: string;
}

interface AllCategoryContractRow extends ClassifiedContractRow {
  categoryKey: Exclude<ContractWorkbenchCategory, "all">;
  categoryLabel: string;
  categoryTone: TagTone;
  detailTo: string | { path: string; query?: Record<string, string | undefined> };
}

const props = defineProps<{
  selectedCategory: ContractWorkbenchCategory;
  insideCount: number;
  insideLifecycleRows?: readonly (ContractLedgerRow & ContractLifecycleLedgerRow)[];
  canManageContracts: boolean;
  selectedProjectId?: string;
  isSelectedProjectSelfOperated?: boolean;
}>();

const isCompact = useCompactViewport();
const HUB_POST_APPROVAL_QUICK_LABELS = ["待盖章", "待上传双签件", "待归档确认"] as const;

function toggleHubStatusQuickFilter(label: string) {
  hubFilters.statusLabel = hubFilters.statusLabel === label ? "" : label;
}

const emit = defineEmits<{
  "update:selectedCategory": [value: ContractWorkbenchCategory];
  "quick-record": [target: "outside" | "upward" | "owner"];
}>();

const auth = useAuthStore();
const OPERATING_PROFILE_READ_ROLES = new Set<string>([
  ...PROJECT_OVERVIEW_READ_ROLE_KEYS,
  ...OWNER_SETTLEMENT_PAYMENT_READ_ROLE_KEYS,
  "contract_staff"
]);
const canReadOperatingProfile = computed(() => {
  const roles = [...(auth.user?.roleKeys ?? []), ...(auth.user?.globalRoleKeys ?? [])];
  return roles.some((role) => OPERATING_PROFILE_READ_ROLES.has(role));
});
const canAccessSignedContractRecord = computed(() =>
  hasNavigationEntryAccess("signed_contract_record", auth.user?.roleKeys, auth.user?.globalRoleKeys)
);
const canAccessProjectWorkbench = computed(() =>
  hasNavigationEntryAccess("project_workbench", auth.user?.roleKeys, auth.user?.globalRoleKeys)
);
const canAccessOwnerSettlementPayments = computed(() =>
  hasNavigationEntryAccess("owner_settlement_payments", auth.user?.roleKeys, auth.user?.globalRoleKeys)
);
const loading = ref(false);
const loadError = ref("");
const externalApps = ref<ExternalContractApplicationListItem[]>([]);
const relationshipLedger = ref<ContractRelationshipLedger | null>(null);
const ownerContracts = ref<ProjectOwnerContractItemReadModel[]>([]);
const ownerEffectiveTotalCents = ref("0");
const projectContractorNameByProjectId = ref<Record<string, string>>({});
const activeProjectId = computed(() => props.selectedProjectId?.trim() || "");
let loadSeq = 0;

const HUB_DEFAULT_SORT: PersonalTableSort = {
  key: "createdAt",
  direction: "desc"
};

const allCategoryColumns: JgLedgerColumnDefinition<AllCategoryContractRow>[] = [
  { key: "categoryLabel", label: "合同分类", required: true, defaultWidth: 112, minWidth: 100, cellRole: "short" },
  { key: "reference", label: "合同编号", required: true, defaultWidth: 200, minWidth: 176, cellRole: "code", sortable: true },
  { key: "contractName", label: "合同名称", required: true, defaultWidth: 220, minWidth: 180, cellRole: "full-name" },
  { key: "projectName", label: "项目", defaultWidth: 200, minWidth: 160, cellRole: "full-name", sortable: true },
  { key: "partyA", label: "甲方", defaultWidth: 180, minWidth: 160, cellRole: "full-name" },
  { key: "partyB", label: "乙方", defaultWidth: 180, minWidth: 160, cellRole: "full-name" },
  { key: "initiatorName", label: "经办人", defaultWidth: 108, minWidth: 96, cellRole: "short" },
  { key: "amountText", label: "合同金额", defaultWidth: 156, minWidth: 148, align: "right", cellRole: "money", sortable: true },
  { key: "statusLabel", label: "当前状态", defaultWidth: 120, minWidth: 112, cellRole: "short" },
  { key: "currentHandler", label: LEDGER_PENDING_HANDLER_COLUMN_TITLE, defaultWidth: 176, minWidth: 148, cellRole: "short" },
  { key: "createdAt", label: "创建时间", defaultWidth: 156, minWidth: 148, cellRole: "time", sortable: true },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 168, minWidth: 148, cellRole: "actions", resizable: false }
];

const outsideColumns: JgLedgerColumnDefinition<ClassifiedContractRow>[] = [
  { key: "sourceBadge", label: "来源", defaultWidth: 108, minWidth: 96, cellRole: "short" },
  { key: "reference", label: "合同编号", required: true, defaultWidth: 200, minWidth: 176, cellRole: "code", sortable: true },
  { key: "contractName", label: "合同名称", required: true, defaultWidth: 220, minWidth: 180, cellRole: "full-name" },
  { key: "projectName", label: "项目", defaultWidth: 200, minWidth: 160, cellRole: "full-name", sortable: true },
  { key: "partyA", label: "甲方（施工企业）", defaultWidth: 180, minWidth: 160, cellRole: "full-name" },
  { key: "partyB", label: "乙方（下游单位）", defaultWidth: 180, minWidth: 160, cellRole: "full-name" },
  { key: "initiatorName", label: "经办人", defaultWidth: 108, minWidth: 96, cellRole: "short" },
  { key: "amountText", label: "合同金额", defaultWidth: 156, minWidth: 148, align: "right", cellRole: "money", sortable: true },
  { key: "statusLabel", label: "当前状态", defaultWidth: 120, minWidth: 112, cellRole: "short" },
  { key: "currentHandler", label: LEDGER_PENDING_HANDLER_COLUMN_TITLE, defaultWidth: 176, minWidth: 148, cellRole: "short" },
  { key: "createdAt", label: "创建时间", defaultWidth: 156, minWidth: 148, cellRole: "time", sortable: true },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 184, minWidth: 168, cellRole: "actions", resizable: false }
];

const upwardColumns: JgLedgerColumnDefinition<ClassifiedContractRow>[] = [
  { key: "sourceBadge", label: "来源", defaultWidth: 108, minWidth: 96, cellRole: "short" },
  { key: "reference", label: "合同编号", required: true, defaultWidth: 200, minWidth: 176, cellRole: "code", sortable: true },
  { key: "contractName", label: "合同名称", required: true, defaultWidth: 220, minWidth: 180, cellRole: "full-name" },
  { key: "projectName", label: "项目", defaultWidth: 200, minWidth: 160, cellRole: "full-name", sortable: true },
  { key: "partyA", label: "甲方（施工企业）", defaultWidth: 180, minWidth: 160, cellRole: "full-name" },
  { key: "partyB", label: "乙方（我方公司）", defaultWidth: 180, minWidth: 160, cellRole: "full-name" },
  { key: "initiatorName", label: "经办人", defaultWidth: 108, minWidth: 96, cellRole: "short" },
  { key: "amountText", label: "对上合同额", defaultWidth: 156, minWidth: 148, align: "right", cellRole: "money", sortable: true },
  { key: "statusLabel", label: "当前状态", defaultWidth: 120, minWidth: 112, cellRole: "short" },
  { key: "currentHandler", label: LEDGER_PENDING_HANDLER_COLUMN_TITLE, defaultWidth: 176, minWidth: 148, cellRole: "short" },
  { key: "createdAt", label: "创建时间", defaultWidth: 156, minWidth: 148, cellRole: "time", sortable: true },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 148, minWidth: 136, cellRole: "actions", resizable: false }
];

const ownerColumns: JgLedgerColumnDefinition<ProjectOwnerContractItemReadModel>[] = [
  { key: "contractCode", label: "业主主合同编号", required: true, defaultWidth: 200, minWidth: 176, cellRole: "code", sortable: true },
  { key: "contractName", label: "合同名称", required: true, defaultWidth: 220, minWidth: 180, cellRole: "full-name" },
  { key: "projectName", label: "项目", defaultWidth: 200, minWidth: 160, cellRole: "full-name", sortable: true },
  { key: "ownerName", label: "业主单位（甲方）", defaultWidth: 180, minWidth: 160, cellRole: "full-name" },
  { key: "affiliateNameSnapshot", label: "总包方（乙方）", defaultWidth: 180, minWidth: 160, cellRole: "full-name" },
  { key: "recordedByName", label: "经办人", defaultWidth: 108, minWidth: 96, cellRole: "short" },
  { key: "effectiveAmount", label: "当前有效总额", defaultWidth: 156, minWidth: 148, align: "right", cellRole: "money", sortable: true },
  { key: "supplementsCount", label: "补充协议", defaultWidth: 96, minWidth: 88, cellRole: "short" },
  { key: "status", label: "状态", defaultWidth: 108, minWidth: 96, cellRole: "short" },
  { key: "createdAt", label: "创建时间", defaultWidth: 156, minWidth: 148, cellRole: "time", sortable: true },
  { key: "operation", label: "操作", required: true, fixed: "right", defaultWidth: 148, minWidth: 136, cellRole: "actions", resizable: false }
];

const allTablePrefs = useTablePreferences<AllCategoryContractRow>({
  pageId: "contract-hub-all",
  schemaVersion: 1,
  userId: () => auth.user?.id,
  columns: allCategoryColumns,
  newlyAddedDefaultKeys: ["currentHandler"],
  defaultSort: HUB_DEFAULT_SORT
});

const outsideTablePrefs = useTablePreferences<ClassifiedContractRow>({
  pageId: "contract-hub-outside",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: outsideColumns,
  newlyAddedDefaultKeys: ["currentHandler"],
  defaultSort: HUB_DEFAULT_SORT
});

const upwardTablePrefs = useTablePreferences<ClassifiedContractRow>({
  pageId: "contract-hub-upward",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: upwardColumns,
  newlyAddedDefaultKeys: ["currentHandler"],
  defaultSort: HUB_DEFAULT_SORT
});

const ownerTablePrefs = useTablePreferences<ProjectOwnerContractItemReadModel>({
  pageId: "contract-hub-owner",
  schemaVersion: 2,
  userId: () => auth.user?.id,
  columns: ownerColumns,
  defaultSort: HUB_DEFAULT_SORT
});

const lastHubSort = reactive<Record<"all" | "outside" | "upward" | "owner", PersonalTableSort | null>>({
  all: allTablePrefs.sort.value ? { ...allTablePrefs.sort.value } : { ...HUB_DEFAULT_SORT },
  outside: outsideTablePrefs.sort.value ? { ...outsideTablePrefs.sort.value } : { ...HUB_DEFAULT_SORT },
  upward: upwardTablePrefs.sort.value ? { ...upwardTablePrefs.sort.value } : { ...HUB_DEFAULT_SORT },
  owner: ownerTablePrefs.sort.value ? { ...ownerTablePrefs.sort.value } : { ...HUB_DEFAULT_SORT }
});

watch(allTablePrefs.storageKey, () => {
  lastHubSort.all = allTablePrefs.sort.value ? { ...allTablePrefs.sort.value } : { ...HUB_DEFAULT_SORT };
});
watch(outsideTablePrefs.storageKey, () => {
  lastHubSort.outside = outsideTablePrefs.sort.value ? { ...outsideTablePrefs.sort.value } : { ...HUB_DEFAULT_SORT };
});
watch(upwardTablePrefs.storageKey, () => {
  lastHubSort.upward = upwardTablePrefs.sort.value ? { ...upwardTablePrefs.sort.value } : { ...HUB_DEFAULT_SORT };
});
watch(ownerTablePrefs.storageKey, () => {
  lastHubSort.owner = ownerTablePrefs.sort.value ? { ...ownerTablePrefs.sort.value } : { ...HUB_DEFAULT_SORT };
});

function handleHubSortChange<TRow extends TableRowData>(
  tab: "all" | "outside" | "upward" | "owner",
  prefs: UseTablePreferencesReturn<TRow>
) {
  const resolved = resolveNextDefaultDescTableSort(
    prefs.sort.value,
    lastHubSort[tab],
    HUB_DEFAULT_SORT
  );
  lastHubSort[tab] = { ...resolved };
  if (
    prefs.sort.value?.key !== resolved.key ||
    prefs.sort.value?.direction !== resolved.direction
  ) {
    prefs.setSort(resolved);
  }
}

function appStatusMeta(status: ExternalContractApplicationStatus): { label: string; tone: TagTone; pending: boolean } {
  const map: Record<ExternalContractApplicationStatus, { label: string; tone: TagTone; pending: boolean }> = {
    draft: { label: "草稿", tone: "default", pending: true },
    in_approval: { label: "审批中", tone: "primary", pending: true },
    returned_for_revision: { label: "退回待修改", tone: "warning", pending: true },
    approved_pending_seal: { label: "待盖章", tone: "warning", pending: true },
    seal_approved_pending_archive: { label: "待上传双签件", tone: "warning", pending: true },
    pending_archive_confirm: { label: "待归档确认", tone: "warning", pending: true },
    effective: { label: "已归档生效", tone: "success", pending: false },
    rejected: { label: "已驳回", tone: "danger", pending: false },
    abandoned: { label: "已作废", tone: "default", pending: false }
  };
  return map[status] ?? { label: formatLedgerStatusToken(status, "处理中"), tone: "default", pending: false };
}

function externalAppActionLabel(status: ExternalContractApplicationStatus, pending: boolean): string {
  if (status === "approved_pending_seal") return "去确认盖章";
  if (status === "seal_approved_pending_archive") return "去上传双签件";
  if (status === "pending_archive_confirm") return "去归档确认";
  return pending ? "继续办理" : "查看详情";
}

function sourceBadgeTheme(sourceKey: SourceKey): TagTone {
  if (sourceKey === "approved_new_contract") return "primary";
  if (sourceKey === "post_sign_record") return "warning";
  return "default";
}

function sourceLabelOf(sourceKey: SourceKey): string {
  if (sourceKey === "approved_new_contract") return "新签送审";
  if (sourceKey === "post_sign_record") return "已签补录";
  return "历史接管";
}

function formatCentsOrUncapped(amountCents: string | null): string {
  if (amountCents === null) return "无固定总价";
  return `¥${centsTextToYuanText(amountCents)}`;
}

function formatRawAmountText(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "—";
  const stripped = trimmed.replace(/^¥\s*/u, "");
  if (/^-?\d+(?:\.\d+)?$/u.test(stripped)) {
    return formatYuanDisplay(stripped);
  }
  return trimmed;
}

function mergeClassifiedRows(
  kind: "outside" | "upward",
  apps: ExternalContractApplicationListItem[],
  ledgerRows: ContractRelationshipLedgerRow[]
): ClassifiedContractRow[] {
  const appById = new Map(apps.map((app) => [app.id, app]));
  const seenApplicationIds = new Set<string>();
  const result: ClassifiedContractRow[] = [];

  for (const row of ledgerRows) {
    if (row.relationship !== kind) continue;
    const linkedApp = row.approvalApplicationId ? appById.get(row.approvalApplicationId) : undefined;
    if (row.approvalApplicationId) seenApplicationIds.add(row.approvalApplicationId);
    const sourceKey: SourceKey =
      row.sourceMode === "approved_new_contract" || linkedApp
        ? "approved_new_contract"
        : row.sourceMode === "post_sign_record"
          ? "post_sign_record"
          : "legacy_takeover";
    result.push({
      rowKey: `ledger:${row.id}`,
      projectId: row.projectId,
      projectName: row.projectName,
      reference: linkedApp?.applicationCode ?? row.reference,
      contractName: linkedApp?.contractName ?? row.name,
      partyA: row.signingParty,
      partyB: row.counterparty,
      initiatorName: linkedApp?.applicantName || row.initiatorName || "",
      createdAt: linkedApp?.createdAt || row.createdAt || row.occurredAt || "",
      amountCents: row.amountCents,
      amountText: row.amountYuan ? formatYuanDisplay(row.amountYuan) : formatCentsOrUncapped(row.amountCents),
      sourceKey,
      sourceLabel: sourceLabelOf(sourceKey),
      statusLabel: row.statusLabel || "已生效",
      statusTone: "success",
      isPending: false,
      currentHandlerNames: linkedApp?.currentHandlerNames,
      currentHandlerMode: linkedApp?.currentHandlerMode,
      currentHandlerSubtitle: linkedApp?.currentHandlerSubtitle,
      myApprovalTurnState: linkedApp?.myApprovalTurnState,
      nodesAheadCount: linkedApp?.nodesAheadCount,
      myUpcomingNodeName: linkedApp?.myUpcomingNodeName,
      detailPath: row.detailPath,
      detailActionLabel: linkedApp ? "查看审批归档" : "前往办理",
      canInitiatePayment: kind === "outside",
      paymentContractKey: row.id
    });
  }

  for (const app of apps) {
    if (app.applicationType !== kind || seenApplicationIds.has(app.id)) continue;
    const statusInfo = appStatusMeta(app.status);
    result.push({
      rowKey: `app:${app.id}`,
      projectId: app.projectId,
      projectName: app.projectName,
      reference: app.paperContractNumber ? `${app.applicationCode}（${app.paperContractNumber}）` : app.applicationCode,
      contractName: app.contractName,
      partyA: app.affiliateNameSnapshot,
      partyB: kind === "upward" ? (app.companyEntityNameSnapshot ?? "我方参与公司") : app.counterpartyName,
      initiatorName: app.applicantName || "",
      createdAt: app.createdAt || app.updatedAt || "",
      amountCents: app.amountNature === "fixed" ? app.amountCents : null,
      amountText: app.amountNature === "fixed" ? formatCentsOrUncapped(app.amountCents) : "无固定总价",
      sourceKey: "approved_new_contract",
      sourceLabel: "新签送审",
      statusLabel: statusInfo.label,
      statusTone: statusInfo.tone,
      isPending: statusInfo.pending,
      currentHandlerNames: app.currentHandlerNames,
      currentHandlerMode: app.currentHandlerMode,
      currentHandlerSubtitle: app.currentHandlerSubtitle,
      myApprovalTurnState: app.myApprovalTurnState,
      nodesAheadCount: app.nodesAheadCount,
      myUpcomingNodeName: app.myUpcomingNodeName,
      detailPath: `/合同工作台/表外对上/${encodeURIComponent(app.id)}`,
      detailActionLabel: externalAppActionLabel(app.status, statusInfo.pending),
      canInitiatePayment: kind === "outside" && app.status === "effective" && Boolean(app.materializedAffiliateFactId),
      paymentContractKey: app.materializedAffiliateFactId ?? app.applicationCode
    });
  }

  return result;
}

const scopedExternalApps = computed(() =>
  activeProjectId.value
    ? externalApps.value.filter((app) => app.projectId === activeProjectId.value)
    : externalApps.value
);
const scopedLedgerRows = computed(() => {
  const rows = relationshipLedger.value?.rows ?? [];
  return activeProjectId.value
    ? rows.filter((row) => row.projectId === activeProjectId.value)
    : rows;
});
const scopedOwnerContracts = computed(() =>
  activeProjectId.value
    ? ownerContracts.value.filter((row) => row.projectId === activeProjectId.value)
    : ownerContracts.value
);
const ledgerMatchesProjectScope = computed(
  () =>
    !activeProjectId.value ||
    (relationshipLedger.value?.rows ?? []).every((row) => row.projectId === activeProjectId.value)
);

function resolveInsideLifecycleStatusLabel(row: ContractLedgerRow & ContractLifecycleLedgerRow): string {
  const status = (row.status ?? "").trim();
  if (
    status === "approved_pending_seal" ||
    status === "pending_seal" ||
    status === "in_seal" ||
    status === "seal_approved_pending_archive" ||
    status === "pending_archive_confirm" ||
    status === "in_approval" ||
    status === "effective"
  ) {
    return contractVersionStatusLabel(status);
  }
  const node = (row.currentNode ?? "").trim();
  if (/待用章|已批待用印|待盖章/.test(node)) return "待盖章";
  if (/待上传归档|待上传签章原件|待上传双签件|待传双签件/.test(node)) return "待上传双签件";
  if (/待确认归档|待归档确认|待主管确认归档/.test(node)) return "待归档确认";
  return node || "办理中";
}

function parseRawAmountCents(raw: string | null | undefined): string | null {
  const text = (raw ?? "").trim();
  if (!text || text === "—" || text === "-" || text.includes("无固定总价")) return null;
  const cleaned = text.replace(/[¥￥,\s]/gu, "").replace(/元$/u, "");
  if (!/^[+-]?\d+(?:\.\d{1,4})?$/u.test(cleaned)) return null;
  try {
    return yuanTextToCentsText(cleaned);
  } catch {
    return null;
  }
}

const insideLedgerRows = computed<ClassifiedContractRow[]>(() => {
  const seenKeys = new Set<string>();
  const effectiveRows: ClassifiedContractRow[] = scopedLedgerRows.value
    .filter((row) => row.relationship === "inside")
    .map((row) => {
      seenKeys.add(row.id);
      if (row.reference) seenKeys.add(row.reference);
      const sourceKey: SourceKey =
        row.sourceMode === "approved_new_contract"
          ? "approved_new_contract"
          : row.sourceMode === "post_sign_record"
            ? "post_sign_record"
            : "legacy_takeover";
      return {
        rowKey: `inside:${row.id}`,
        projectId: row.projectId,
        projectName: row.projectName,
        reference: row.reference,
        contractName: row.name,
        partyA: row.signingParty,
        partyB: row.counterparty,
        initiatorName: row.initiatorName || "",
        createdAt: row.createdAt || row.occurredAt || "",
        amountCents: row.amountCents,
        amountText: row.amountYuan ? formatYuanDisplay(row.amountYuan) : formatCentsOrUncapped(row.amountCents),
        sourceKey,
        sourceLabel: sourceLabelOf(sourceKey),
        statusLabel: row.statusLabel || "已生效",
        statusTone: "success",
        isPending: false,
        detailPath: row.detailPath,
        detailActionLabel: "查看详情",
        canInitiatePayment: false,
        paymentContractKey: row.id
      };
    });

  const pendingInsideRows: ClassifiedContractRow[] = [];
  for (const row of props.insideLifecycleRows ?? []) {
    if (activeProjectId.value && row.projectId && row.projectId !== activeProjectId.value) continue;
    const rawStatus = (row.status ?? "").trim();
    if (rawStatus === "draft" || rawStatus === "abandoned" || rawStatus === "voided") continue;
    const rowContractId = row.contractId?.trim() || row.id;
    if (seenKeys.has(row.id) || seenKeys.has(rowContractId) || (row.contractNo && seenKeys.has(row.contractNo))) {
      continue;
    }
    seenKeys.add(row.id);
    seenKeys.add(rowContractId);
    if (row.contractNo) seenKeys.add(row.contractNo);
    const statusLabel = resolveInsideLifecycleStatusLabel(row);
    const isEffective = rawStatus === "effective" || statusLabel === "已生效";
    const sourceKey: SourceKey = row.source === "historical_takeover" ? "legacy_takeover" : "approved_new_contract";
    const takeoverRoute = historicalTakeoverRouteForContractLedgerRow(row);
    const detailPath = takeoverRoute
      ? `${takeoverRoute.path}?projectId=${encodeURIComponent(takeoverRoute.query.projectId)}&takeoverId=${encodeURIComponent(takeoverRoute.query.takeoverId)}`
      : `/合同管理/${encodeURIComponent(row.id)}`;
    const detailActionLabel = takeoverRoute
      ? historicalTakeoverOperationLabel(row)
      : contractPostApprovalActionLabel(row);
    pendingInsideRows.push({
      rowKey: `inside-live:${row.id}`,
      projectId: row.projectId ?? "",
      projectName: row.project || "",
      reference: row.contractNo || "—",
      contractName: row.name || "—",
      partyA: row.partyA || row.signingParty || "—",
      partyB: row.partyB || row.counterparty || "—",
      initiatorName: row.initiatorName || "",
      createdAt: row.createdAt || row.updatedAt || "",
      amountCents: parseRawAmountCents(row.amount),
      amountText: formatRawAmountText(row.amount),
      sourceKey,
      sourceLabel: sourceLabelOf(sourceKey),
      statusLabel,
      statusTone: isEffective ? "success" : (row.nodeTone || "warning"),
      isPending: !isEffective,
      currentHandlerNames: row.currentHandlerNames,
      currentHandlerMode: row.currentHandlerMode,
      currentHandlerSubtitle: row.currentHandlerSubtitle,
      myApprovalTurnState: row.myApprovalTurnState,
      nodesAheadCount: row.nodesAheadCount,
      myUpcomingNodeName: row.myUpcomingNodeName,
      detailPath,
      detailActionLabel,
      canInitiatePayment: Boolean(row.canCreatePayment && row.projectId),
      paymentContractKey: rowContractId
    });
  }

  return [...pendingInsideRows, ...effectiveRows];
});

const outsideRows = computed(() =>
  props.isSelectedProjectSelfOperated
    ? []
    : mergeClassifiedRows("outside", scopedExternalApps.value, scopedLedgerRows.value)
);
const upwardRows = computed(() =>
  props.isSelectedProjectSelfOperated
    ? []
    : mergeClassifiedRows("upward", scopedExternalApps.value, scopedLedgerRows.value)
);
const outsidePendingCount = computed(
  () => outsideRows.value.filter((row) => row.isPending).length
);

const allCategoryRows = computed<AllCategoryContractRow[]>(() => [
  ...insideLedgerRows.value.map((row) => ({
    ...row,
    categoryKey: "inside" as const,
    categoryLabel: "表内合同",
    categoryTone: "primary" as const,
    detailTo: row.detailPath
  })),
  ...outsideRows.value.map((row) => ({
    ...row,
    rowKey: `all-outside:${row.rowKey}`,
    categoryKey: "outside" as const,
    categoryLabel: "表外合同",
    categoryTone: "warning" as const,
    detailTo: row.detailPath
  })),
  ...upwardRows.value.map((row) => ({
    ...row,
    rowKey: `all-upward:${row.rowKey}`,
    categoryKey: "upward" as const,
    categoryLabel: "对上合同",
    categoryTone: "default" as const,
    detailTo: row.detailPath
  })),
  ...scopedOwnerContracts.value.map((row) => ({
    rowKey: `all-owner:${row.id}`,
    projectId: row.projectId,
    projectName: row.projectName ?? "",
    reference: row.contractCode || "—",
    contractName: row.contractName || "—",
    partyA: row.ownerName || "—",
    partyB: ownerContractorPartyName(row),
    initiatorName: row.recordedByName || "",
    createdAt: row.createdAt || "",
    amountCents: row.effectiveAmountCents ?? row.amountCents ?? null,
    amountText: formatOwnerAmount(row),
    sourceKey: "post_sign_record" as const,
    sourceLabel: "已签补录",
    statusLabel: ownerStatusLabel(row.status),
    statusTone: ownerStatusTheme(row.status),
    isPending: row.status === "pending_confirm",
    detailPath: "",
    detailTo: ownerContractRouteLocation(row),
    detailActionLabel: canAccessSignedContractRecord.value ? "查看 / 补充协议" : "查看详情",
    canInitiatePayment: false,
    paymentContractKey: "",
    categoryKey: "owner" as const,
    categoryLabel: "业主主合同",
    categoryTone: "success" as const
  }))
]);

const hubFilters = reactive({
  keyword: "",
  categoryKey: "",
  projectName: "",
  statusLabel: "",
  sourceKey: ""
});
const showMoreHubFilters = ref(false);
const showHubTable = computed(
  () =>
    props.selectedCategory === "all" ||
    props.selectedCategory === "outside" ||
    props.selectedCategory === "upward" ||
    props.selectedCategory === "owner"
);
const categoryTabs = computed<JgLedgerCardTab[]>(() => {
  const tabs: JgLedgerCardTab[] = [
    { value: "all", label: "全部合同", count: totalVisibleCount.value },
    { value: "inside", label: "表内合同", count: props.insideCount }
  ];
  if (!props.isSelectedProjectSelfOperated) {
    tabs.push(
      { value: "outside", label: "表外合同", count: outsideRows.value.length },
      { value: "upward", label: "对上合同", count: upwardRows.value.length }
    );
  }
  tabs.push({ value: "owner", label: "业主主合同", count: scopedOwnerContracts.value.length });
  return tabs;
});

function ownerContractRouteLocation(row: ProjectOwnerContractItemReadModel) {
  if (canAccessSignedContractRecord.value) {
    return { path: '/合同工作台/已签补录', query: { type: 'owner', projectId: row.projectId } };
  }
  if (canAccessProjectWorkbench.value) {
    return { path: "/项目经营", query: { projectId: row.projectId } };
  }
  if (canAccessOwnerSettlementPayments.value) {
    return { path: "/业主结算与收款", query: { projectId: row.projectId } };
  }
  return { path: "/合同工作台" };
}

function ownerContractorPartyName(row: ProjectOwnerContractItemReadModel): string {
  const extended = row as ProjectOwnerContractItemReadModel & {
    contractorPartyName?: string | null;
    generalContractorNameSnapshot?: string | null;
  };
  const direct =
    extended.contractorPartyName?.trim() ||
    extended.generalContractorNameSnapshot?.trim() ||
    row.affiliateNameSnapshot?.trim();
  if (direct) return direct;

  const ledgerRows = relationshipLedger.value?.rows ?? [];
  const matchedOwnerLedgerRow = ledgerRows.find(
    (item) =>
      item.relationship === "owner" &&
      (item.id === row.id || (row.contractCode && item.reference === row.contractCode)) &&
      item.counterparty?.trim()
  );
  if (matchedOwnerLedgerRow?.counterparty?.trim()) {
    return matchedOwnerLedgerRow.counterparty.trim();
  }
  const matchedProjectEnterpriseRow = ledgerRows.find(
    (item) =>
      item.projectId === row.projectId &&
      (item.relationship === "outside" || item.relationship === "upward") &&
      item.signingParty?.trim()
  );
  if (matchedProjectEnterpriseRow?.signingParty?.trim()) {
    return matchedProjectEnterpriseRow.signingParty.trim();
  }
  const matchedExternalApp = externalApps.value.find(
    (app) => app.projectId === row.projectId && app.affiliateNameSnapshot?.trim()
  );
  if (matchedExternalApp?.affiliateNameSnapshot?.trim()) {
    return matchedExternalApp.affiliateNameSnapshot.trim();
  }
  const profileFallback = projectContractorNameByProjectId.value[row.projectId]?.trim();
  return profileFallback || "—";
}

watch(
  () => props.isSelectedProjectSelfOperated,
  (selfOperated) => {
    if (
      selfOperated &&
      (props.selectedCategory === "outside" || props.selectedCategory === "upward")
    ) {
      emit("update:selectedCategory", "inside");
    }
  }
);
const hubCategoryOptions = computed(() => {
  const options = [
    { label: "全部分类", value: "" },
    { label: "表内合同", value: "inside" }
  ];
  if (!props.isSelectedProjectSelfOperated) {
    options.push(
      { label: "表外合同", value: "outside" },
      { label: "对上合同", value: "upward" }
    );
  }
  options.push({ label: "业主主合同", value: "owner" });
  return options;
});
const hubSourceOptions = [
  { label: "全部来源", value: "" },
  { label: "新签送审", value: "approved_new_contract" },
  { label: "已签补录", value: "post_sign_record" },
  { label: "历史接管", value: "legacy_takeover" }
];
const hubProjectOptions = computed(() => {
  const names =
    props.selectedCategory === "all"
      ? allCategoryRows.value.map((row) => row.projectName)
      : props.selectedCategory === "outside"
        ? outsideRows.value.map((row) => row.projectName)
        : props.selectedCategory === "upward"
          ? upwardRows.value.map((row) => row.projectName)
          : scopedOwnerContracts.value.map((row) => row.projectName ?? "");
  const unique = [...new Set(names.filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-CN"));
  return [{ label: "全部项目", value: "" }, ...unique.map((name) => ({ label: name, value: name }))];
});
const hubStatusOptions = computed(() => {
  const labels =
    props.selectedCategory === "all"
      ? allCategoryRows.value.map((row) => row.statusLabel)
      : props.selectedCategory === "outside"
        ? outsideRows.value.map((row) => row.statusLabel)
        : props.selectedCategory === "upward"
          ? upwardRows.value.map((row) => row.statusLabel)
          : scopedOwnerContracts.value.map((row) => ownerStatusLabel(row.status));
  const unique = [...new Set(labels.filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-CN"));
  return [{ label: "全部状态", value: "" }, ...unique.map((label) => ({ label, value: label }))];
});
const activeHubAdvancedCount = computed(() =>
  (props.selectedCategory === "outside" || props.selectedCategory === "upward") && hubFilters.sourceKey ? 1 : 0
);
const mobileHubActiveFilterCount = computed(() =>
  [
    props.selectedCategory === "all" ? hubFilters.categoryKey : "",
    !activeProjectId.value ? hubFilters.projectName : "",
    hubFilters.statusLabel,
    activeHubAdvancedCount.value > 0 ? hubFilters.sourceKey : ""
  ].filter(Boolean).length
);
const activeHubResultCount = computed(() => {
  if (props.selectedCategory === "all") return sortedAllCategoryRows.value.length;
  if (props.selectedCategory === "outside") return sortedOutsideRows.value.length;
  if (props.selectedCategory === "upward") return sortedUpwardRows.value.length;
  if (props.selectedCategory === "owner") return sortedOwnerContracts.value.length;
  return null;
});
const hasActiveHubFilters = computed(() =>
  Boolean(
    hubFilters.keyword.trim() ||
      (props.selectedCategory === "all" && hubFilters.categoryKey) ||
      (!activeProjectId.value && hubFilters.projectName) ||
      hubFilters.statusLabel ||
      activeHubAdvancedCount.value > 0
  )
);
const activeHubChips = computed<JgFilterChip[]>(() => {
  const chips: JgFilterChip[] = [];
  if (hubFilters.keyword.trim()) {
    chips.push({ key: "keyword", label: "关键词", valueLabel: hubFilters.keyword.trim() });
  }
  if (props.selectedCategory === "all" && hubFilters.categoryKey) {
    const label = hubCategoryOptions.value.find((item) => item.value === hubFilters.categoryKey)?.label ?? "已选分类";
    chips.push({ key: "categoryKey", label: "分类", valueLabel: label });
  }
  if (!activeProjectId.value && hubFilters.projectName) {
    chips.push({ key: "projectName", label: "项目", valueLabel: hubFilters.projectName });
  }
  if (hubFilters.statusLabel) {
    chips.push({ key: "statusLabel", label: "状态", valueLabel: hubFilters.statusLabel });
  }
  if (hubFilters.sourceKey && (props.selectedCategory === "outside" || props.selectedCategory === "upward")) {
    const label = hubSourceOptions.find((item) => item.value === hubFilters.sourceKey)?.label ?? "已选来源";
    chips.push({ key: "sourceKey", label: "来源", valueLabel: label });
  }
  return chips;
});

function resetHubFilters() {
  hubFilters.keyword = "";
  hubFilters.categoryKey = "";
  hubFilters.projectName = "";
  hubFilters.statusLabel = "";
  hubFilters.sourceKey = "";
}

function removeHubChip(key: string) {
  if (key === "keyword") hubFilters.keyword = "";
  else if (key === "categoryKey") hubFilters.categoryKey = "";
  else if (key === "projectName") hubFilters.projectName = "";
  else if (key === "statusLabel") hubFilters.statusLabel = "";
  else if (key === "sourceKey") hubFilters.sourceKey = "";
}

function filterClassifiedRows(rows: ClassifiedContractRow[]): ClassifiedContractRow[] {
  const keyword = hubFilters.keyword.trim().toLocaleLowerCase();
  return rows.filter((row) => {
    if (!activeProjectId.value && hubFilters.projectName && row.projectName !== hubFilters.projectName) return false;
    if (hubFilters.statusLabel && row.statusLabel !== hubFilters.statusLabel) return false;
    if (hubFilters.sourceKey && row.sourceKey !== hubFilters.sourceKey) return false;
    if (!keyword) return true;
    return [row.reference, row.contractName, row.projectName, row.partyA, row.partyB, row.initiatorName, row.statusLabel, row.sourceLabel]
      .some((part) => part.toLocaleLowerCase().includes(keyword));
  });
}

function parseTimestampMs(value?: string | null): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseAmountBigInt(cents?: string | null): bigint | null {
  if (!cents) return null;
  try {
    return BigInt(cents);
  } catch {
    return null;
  }
}

function compareNullableBigInt(left: bigint | null, right: bigint | null, dir: number): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  if (left === right) return 0;
  return left < right ? -dir : dir;
}

function sortClassifiedRows<TRow extends ClassifiedContractRow>(rows: TRow[], sort: PersonalTableSort | null): TRow[] {
  const activeSort = sort ?? HUB_DEFAULT_SORT;
  const dir = activeSort.direction === "asc" ? 1 : -1;
  return [...rows].sort((left, right) => {
    let cmp = 0;
    if (activeSort.key === "reference") {
      cmp = left.reference.localeCompare(right.reference, "zh-CN") * dir;
    } else if (activeSort.key === "projectName") {
      cmp = left.projectName.localeCompare(right.projectName, "zh-CN") * dir;
    } else if (activeSort.key === "amountText") {
      cmp = compareNullableBigInt(parseAmountBigInt(left.amountCents), parseAmountBigInt(right.amountCents), dir);
    } else {
      cmp = (parseTimestampMs(left.createdAt) - parseTimestampMs(right.createdAt)) * dir;
    }
    if (cmp !== 0) return cmp;
    return right.rowKey.localeCompare(left.rowKey, "zh-CN");
  });
}

function sortOwnerRows(
  rows: ProjectOwnerContractItemReadModel[],
  sort: PersonalTableSort | null
): ProjectOwnerContractItemReadModel[] {
  const activeSort = sort ?? HUB_DEFAULT_SORT;
  const dir = activeSort.direction === "asc" ? 1 : -1;
  return [...rows].sort((left, right) => {
    let cmp = 0;
    if (activeSort.key === "contractCode") {
      cmp = (left.contractCode ?? "").localeCompare(right.contractCode ?? "", "zh-CN") * dir;
    } else if (activeSort.key === "projectName") {
      cmp = (left.projectName ?? "").localeCompare(right.projectName ?? "", "zh-CN") * dir;
    } else if (activeSort.key === "effectiveAmount") {
      cmp = compareNullableBigInt(
        parseAmountBigInt(left.effectiveAmountCents ?? left.amountCents),
        parseAmountBigInt(right.effectiveAmountCents ?? right.amountCents),
        dir
      );
    } else {
      cmp = (parseTimestampMs(left.createdAt) - parseTimestampMs(right.createdAt)) * dir;
    }
    if (cmp !== 0) return cmp;
    return right.id.localeCompare(left.id, "zh-CN");
  });
}

const filteredAllCategoryRows = computed(() => {
  const keyword = hubFilters.keyword.trim().toLocaleLowerCase();
  return allCategoryRows.value.filter((row) => {
    if (hubFilters.categoryKey && row.categoryKey !== hubFilters.categoryKey) return false;
    if (!activeProjectId.value && hubFilters.projectName && row.projectName !== hubFilters.projectName) return false;
    if (hubFilters.statusLabel && row.statusLabel !== hubFilters.statusLabel) return false;
    if (!keyword) return true;
    return [
      row.categoryLabel,
      row.reference,
      row.contractName,
      row.projectName,
      row.partyA,
      row.partyB,
      row.initiatorName,
      row.statusLabel,
      row.sourceLabel
    ].some((part) => part.toLocaleLowerCase().includes(keyword));
  });
});
const filteredOutsideRows = computed(() => filterClassifiedRows(outsideRows.value));
const filteredUpwardRows = computed(() => filterClassifiedRows(upwardRows.value));
const filteredOwnerContracts = computed(() => {
  const keyword = hubFilters.keyword.trim().toLocaleLowerCase();
  return scopedOwnerContracts.value.filter((row) => {
    const statusText = ownerStatusLabel(row.status);
    if (!activeProjectId.value && hubFilters.projectName && (row.projectName ?? "") !== hubFilters.projectName) return false;
    if (hubFilters.statusLabel && statusText !== hubFilters.statusLabel) return false;
    if (!keyword) return true;
    return [
      row.contractCode ?? "",
      row.contractName ?? "",
      row.projectName ?? "",
      row.ownerName ?? "",
      ownerContractorPartyName(row),
      row.recordedByName ?? "",
      statusText
    ].some((part) => part.toLocaleLowerCase().includes(keyword));
  });
});

const sortedAllCategoryRows = computed(() => sortClassifiedRows(filteredAllCategoryRows.value, allTablePrefs.sort.value));
const sortedOutsideRows = computed(() => sortClassifiedRows(filteredOutsideRows.value, outsideTablePrefs.sort.value));
const sortedUpwardRows = computed(() => sortClassifiedRows(filteredUpwardRows.value, upwardTablePrefs.sort.value));
const sortedOwnerContracts = computed(() => sortOwnerRows(filteredOwnerContracts.value, ownerTablePrefs.sort.value));

watch(() => props.selectedCategory, () => {
  resetHubFilters();
  showMoreHubFilters.value = false;
});

watch(
  () => props.selectedProjectId,
  () => {
    hubFilters.projectName = "";
    void loadAll();
  }
);

function sumKnownCents(rows: ClassifiedContractRow[]): string {
  const total = rows.reduce((sum, row) => {
    if (!row.amountCents || row.isPending) return sum;
    try {
      return sum + BigInt(row.amountCents);
    } catch {
      return sum;
    }
  }, 0n);
  return `¥${centsTextToYuanText(total.toString())}`;
}

const insideKnownAmountText = computed(() => {
  if (!ledgerMatchesProjectScope.value) {
    return insideLedgerRows.value.length ? sumKnownCents(insideLedgerRows.value) : "¥0.00";
  }
  const insideTotal = relationshipLedger.value?.totals.find((item) => item.relationship === "inside");
  if (!insideTotal) return "";
  return insideTotal.knownAmountYuan
    ? formatYuanDisplay(insideTotal.knownAmountYuan)
    : `¥${centsTextToYuanText(insideTotal.knownAmountCents)}`;
});
const outsideKnownAmountText = computed(() => {
  if (props.isSelectedProjectSelfOperated) return "已生效 ¥0.00";
  if (ledgerMatchesProjectScope.value) {
    const outsideTotal = relationshipLedger.value?.totals.find((item) => item.relationship === "outside");
    if (outsideTotal) {
      return `已生效 ${outsideTotal.knownAmountYuan ? formatYuanDisplay(outsideTotal.knownAmountYuan) : `¥${centsTextToYuanText(outsideTotal.knownAmountCents)}`}`;
    }
  }
  return `已生效 ${sumKnownCents(outsideRows.value)}`;
});
const upwardKnownAmountText = computed(() => {
  if (props.isSelectedProjectSelfOperated) return "¥0.00";
  if (ledgerMatchesProjectScope.value) {
    const upwardTotal = relationshipLedger.value?.totals.find((item) => item.relationship === "upward");
    if (upwardTotal) {
      return upwardTotal.knownAmountYuan
        ? formatYuanDisplay(upwardTotal.knownAmountYuan)
        : `¥${centsTextToYuanText(upwardTotal.knownAmountCents)}`;
    }
  }
  return sumKnownCents(upwardRows.value);
});
const ownerEffectiveTotalText = computed(() => {
  const ownersMatchScope =
    !activeProjectId.value ||
    ownerContracts.value.every((row) => row.projectId === activeProjectId.value);
  if (ownersMatchScope) {
    return `¥${centsTextToYuanText(ownerEffectiveTotalCents.value || "0")}`;
  }
  const scopedTotal = scopedOwnerContracts.value.reduce((sum, row) => {
    if (row.status !== "effective" || row.amountNature === "uncapped") return sum;
    const raw = row.effectiveAmountCents ?? row.amountCents;
    if (!raw) return sum;
    try {
      return sum + BigInt(raw);
    } catch {
      return sum;
    }
  }, 0n);
  return formatCentsDisplay(scopedTotal.toString());
});
const totalVisibleCount = computed(
  () =>
    Math.max(props.insideCount, insideLedgerRows.value.length) +
    outsideRows.value.length +
    upwardRows.value.length +
    scopedOwnerContracts.value.length
);

function formatOwnerAmount(row: ProjectOwnerContractItemReadModel): string {
  if (row.amountNature === "uncapped") {
    return row.effectiveAmountCents
      ? `暂估 ¥${centsTextToYuanText(row.effectiveAmountCents)}`
      : "无固定总价";
  }
  return `¥${centsTextToYuanText(row.effectiveAmountCents ?? row.amountCents ?? "0")}`;
}

function ownerStatusLabel(status: ProjectOwnerContractItemReadModel["status"]): string {
  const map: Record<ProjectOwnerContractItemReadModel["status"], string> = {
    pending_confirm: "待主管确认",
    effective: "已生效",
    returned: "已退回",
    withdrawn: "已撤回",
    voided: "已作废"
  };
  return map[status] ?? formatLedgerStatusToken(status, "处理中");
}

function ownerStatusTheme(status: ProjectOwnerContractItemReadModel["status"]): TagTone {
  if (status === "effective") return "success";
  if (status === "pending_confirm") return "warning";
  if (status === "returned") return "danger";
  return "default";
}

function onCategoryChange(value: string | number) {
  emit("update:selectedCategory", String(value) as ContractWorkbenchCategory);
}

async function loadAll() {
  const seq = ++loadSeq;
  const projectId = activeProjectId.value || undefined;
  loading.value = true;
  loadError.value = "";
  const errors: string[] = [];
  const [appsRes, ledgerRes, ownersRes] = await Promise.allSettled([
    listExternalContractApplications(projectId ? { projectId } : undefined),
    fetchContractRelationshipLedger({
      section: "contracts",
      ...(projectId ? { projectId } : {})
    }),
    fetchVisibleOwnerContractsLedger(projectId)
  ]);
  if (seq !== loadSeq) return;

  if (appsRes.status === "fulfilled") {
    externalApps.value = appsRes.value;
  } else {
    errors.push("新签表外/对上审批列表读取受限");
  }

  if (ledgerRes.status === "fulfilled") {
    relationshipLedger.value = ledgerRes.value;
  } else {
    errors.push("分类小计台账读取受限");
  }

  if (ownersRes.status === "fulfilled") {
    ownerContracts.value = ownersRes.value.contracts;
    ownerEffectiveTotalCents.value = ownersRes.value.summary.effectiveFixedTotalCents;
    const missingProjectIds = Array.from(
      new Set(
        ownerContracts.value
          .filter((row) => ownerContractorPartyName(row) === "—" && Boolean(row.projectId))
          .map((row) => row.projectId)
      )
    );
    if (canReadOperatingProfile.value && missingProjectIds.length) {
      const uncachedProjectIds = missingProjectIds.filter(
        (projectId) => !(projectId in projectContractorNameByProjectId.value)
      );
      if (uncachedProjectIds.length) {
        const profiles = await Promise.allSettled(
          uncachedProjectIds.map(async (projectId) => {
            const profile = await fetchProjectOperatingProfile(projectId);
            const name =
              profile.generalContractorCompany?.name?.trim() ||
              profile.constructionEnterprise?.name?.trim() ||
              "";
            return [projectId, name] as const;
          })
        );
        const nextMap = { ...projectContractorNameByProjectId.value };
        for (const entry of profiles) {
          if (entry.status === "fulfilled" && entry.value[1]) {
            nextMap[entry.value[0]] = entry.value[1];
          }
        }
        if (seq === loadSeq) {
          projectContractorNameByProjectId.value = nextMap;
        }
      }
    }
  } else {
    errors.push("业主主合同台账读取受限");
  }

  if (seq !== loadSeq) return;
  if (errors.length === 3) {
    loadError.value = "当前账号暂无法读取跨分类合同汇总，请检查项目授权后重试。";
  }
  loading.value = false;
}

onMounted(() => {
  void loadAll();
});

defineExpose({ refresh: loadAll });
</script>

<style scoped>
.classification-hub {
  display: grid;
  gap: var(--jg-space-md);
  padding: var(--jg-space-md);
  min-width: 0;
}

.classification-hub__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
  border-bottom: var(--jg-border-width-base) solid var(--jg-color-border);
}

.classification-hub__tabs {
  flex: 1;
  min-width: 0;
}

.classification-hub__tabs :deep(.t-tabs__nav-container::after),
.classification-hub__tabs :deep(.t-tabs__content) {
  display: none;
}

.classification-hub__subtotals {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--jg-space-sm);
}

.subtotal-card {
  height: auto;
  width: 100%;
  min-width: 0;
  justify-content: flex-start;
  align-items: flex-start;
  text-align: left;
  white-space: normal;
  padding: var(--jg-space-md);
  border-radius: var(--jg-radius-panel);
  border-color: var(--jg-color-border);
  background: var(--jg-color-bg-muted);
  cursor: pointer;
}

.subtotal-card :deep(.t-button__text) {
  display: block;
  width: 100%;
  min-width: 0;
}

.subtotal-card.is-active {
  border-color: var(--jg-color-brand);
  background: var(--jg-color-bg-surface);
}

.subtotal-card__body {
  display: grid;
  gap: var(--jg-space-xs);
  width: 100%;
  min-width: 0;
  text-align: left;
  color: var(--jg-color-text-primary);
}

.subtotal-card__title {
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  color: var(--jg-color-text-secondary);
}

.subtotal-card__value {
  font-size: var(--jg-font-size-section-title);
  font-weight: var(--jg-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

.subtotal-card__meta {
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  color: var(--jg-color-text-tertiary);
}

.classification-hub__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-sm);
}

.classification-hub__hint {
  margin: 0;
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
}

.classification-hub__actions,
.classification-hub__row-actions,
.classification-hub__quick-chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--jg-space-sm);
}

.classification-hub__mobile-list {
  display: grid;
  gap: var(--jg-space-sm);
}

.classification-hub__filter-select {
  flex: 0 1 180px;
  min-width: 148px;
}

.classification-hub__advanced-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 168px;
}

.classification-hub__advanced-label {
  font-size: var(--jg-font-size-meta);
  color: var(--jg-color-text-secondary);
  font-weight: var(--jg-font-weight-medium);
}

.classification-hub__alert {
  margin: 0;
}

@media (max-width: 1023px) {
  .classification-hub__subtotals {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  .classification-hub__subtotals {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--jg-space-xs);
  }

  .subtotal-card {
    min-height: 52px;
    padding: var(--jg-space-sm) var(--jg-space-sm-plus);
  }

  .subtotal-card__title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .subtotal-card__value {
    font-size: var(--jg-font-size-body);
  }

  .subtotal-card__meta {
    display: none;
  }

  .classification-hub__filter-select,
  .classification-hub__advanced-field {
    flex: 1 1 100%;
    width: 100%;
    min-width: 0;
  }
}
</style>
