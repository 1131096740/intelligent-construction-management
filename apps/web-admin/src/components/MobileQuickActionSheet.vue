<script lang="ts">
import {
  canPerform,
  hasNavigationEntryAccess,
  type NavigationEntryKey,
  type RoleKey
} from "@jiangkong/shared-domain";
import type { JgNavIconName } from "./JgNavIcon.vue";

type QuickActionPermission = Parameters<typeof canPerform>[0];

export interface MobileQuickAction {
  key: string;
  label: string;
  description: string;
  path: string;
  icon: JgNavIconName;
  access: NavigationEntryKey;
  requiredAction?: QuickActionPermission;
  requiredRoles?: readonly RoleKey[];
}

export const MOBILE_QUICK_ACTION_DEFINITIONS: readonly MobileQuickAction[] = [
  {
    key: "expense-claim",
    label: "费用报销",
    description: "日常与垫付报销",
    path: "/费用与报销工作台/新建",
    icon: "expense",
    access: "expense_claim_workbench"
  },
  {
    key: "spot-procurement",
    label: "零星材料采购",
    description: "现场零星采购",
    path: "/零星采购工作台",
    icon: "procurement",
    access: "spot_procurement_workbench",
    requiredAction: "spot_procurement.create"
  },
  {
    key: "general-procurement",
    label: "综合采购申请",
    description: "办公与综合采购",
    path: "/综合采购申请",
    icon: "ledger",
    access: "general_procurement_request"
  },
  {
    key: "new-contract",
    label: "新建合同",
    description: "起草并送审合同",
    path: "/合同工作台/新建",
    icon: "contract",
    access: "contract_workbench",
    requiredAction: "contract.create"
  },
  {
    key: "signed-settlement",
    label: "已签结算登记",
    description: "登记已签结算单",
    path: "/结算工作台/已签登记",
    icon: "settlement",
    access: "settlement_workbench",
    requiredRoles: ["contract_staff", "contract_director"]
  },
  {
    key: "signed-contract-record",
    label: "已签合同补录",
    description: "补录已签合同",
    path: "/合同工作台/已签补录",
    icon: "archive",
    access: "signed_contract_record"
  },
  {
    key: "new-payment",
    label: "发起付款",
    description: "发起付款申请",
    path: "/付款工作台/新建",
    icon: "payment",
    access: "payment_workbench",
    requiredAction: "payment.create"
  }
];

export function resolveMobileQuickActions(
  roleKeys: readonly RoleKey[] | undefined,
  globalRoleKeys: readonly RoleKey[] = roleKeys ?? []
): MobileQuickAction[] {
  const effectiveRoles = roleKeys ?? [];
  const combinedRoles = [...effectiveRoles, ...globalRoleKeys];
  return MOBILE_QUICK_ACTION_DEFINITIONS.filter((item) => {
    if (!hasNavigationEntryAccess(item.access, effectiveRoles, globalRoleKeys)) {
      return false;
    }
    if (item.requiredAction && !canPerform(item.requiredAction, combinedRoles)) {
      return false;
    }
    if (item.requiredRoles?.length && !item.requiredRoles.some((role) => combinedRoles.includes(role))) {
      return false;
    }
    return true;
  });
}
</script>

<script setup lang="ts">
import { computed } from "vue";
import JgNavIcon from "./JgNavIcon.vue";

const props = withDefaults(defineProps<{
  visible: boolean;
  roleKeys?: readonly RoleKey[];
  globalRoleKeys?: readonly RoleKey[];
}>(), {
  roleKeys: undefined,
  globalRoleKeys: undefined
});

const emit = defineEmits<{
  "update:visible": [value: boolean];
  select: [action: MobileQuickAction];
}>();

const actions = computed(() =>
  resolveMobileQuickActions(props.roleKeys, props.globalRoleKeys)
);

function handleClose() {
  emit("update:visible", false);
}

function handleSelect(action: MobileQuickAction) {
  emit("update:visible", false);
  emit("select", action);
}
</script>

<template>
  <t-dialog
    :visible="visible"
    attach="body"
    header="快速发起业务"
    placement="center"
    class="mobile-quick-action-sheet"
    :footer="false"
    :close-on-overlay-click="true"
    :close-on-esc-keydown="true"
    destroy-on-close
    @update:visible="(next: boolean) => emit('update:visible', next)"
    @close="handleClose"
  >
    <div
      v-if="actions.length"
      class="quick-action-grid"
      role="list"
      aria-label="常用发起入口"
    >
      <t-button
        v-for="item in actions"
        :key="item.key"
        variant="outline"
        class="quick-action-tile"
        role="listitem"
        @click="handleSelect(item)"
      >
        <span class="quick-action-tile__inner">
          <span
            class="quick-action-tile__icon"
            aria-hidden="true"
          >
            <JgNavIcon
              :name="item.icon"
              :size="20"
            />
          </span>
          <span class="quick-action-tile__copy">
            <strong class="quick-action-tile__label">{{ item.label }}</strong>
            <span class="quick-action-tile__desc">{{ item.description }}</span>
          </span>
        </span>
      </t-button>
    </div>
    <t-empty
      v-else
      title="当前岗位暂无可快速发起的业务"
      description="如需办理其他业务，请前往「全部业务」导航。"
    />
  </t-dialog>
</template>

<style scoped>
.quick-action-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--jg-space-sm);
  padding-bottom: env(safe-area-inset-bottom);
  container-name: jg-quick-actions;
  container-type: inline-size;
}

.quick-action-tile {
  height: auto;
  min-height: 76px;
  padding: var(--jg-space-md);
  justify-content: flex-start;
  text-align: left;
  border-color: var(--jg-color-border);
  border-radius: var(--jg-radius-panel);
  background: var(--jg-color-bg-surface);
  white-space: normal;
}

.quick-action-tile__inner {
  display: flex;
  align-items: flex-start;
  gap: var(--jg-space-sm);
  width: 100%;
  min-width: 0;
}

.quick-action-tile__icon {
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  inline-size: 36px;
  block-size: 36px;
  border-radius: var(--jg-radius-control);
  background: var(--jg-color-bg-brand-soft);
  color: var(--jg-color-brand);
}

.quick-action-tile__copy {
  display: grid;
  gap: var(--jg-space-xs);
  min-width: 0;
  flex: 1 1 auto;
}

.quick-action-tile__label {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-body);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-tight);
}

.quick-action-tile__desc {
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-regular);
  line-height: var(--jg-line-height-tight);
  overflow-wrap: break-word;
  text-wrap: pretty;
}

@container jg-quick-actions (max-width: 356px) {
  .quick-action-tile {
    min-height: 68px;
    padding: var(--jg-space-sm-plus) var(--jg-space-sm);
  }

  .quick-action-tile__inner {
    gap: var(--jg-space-xs);
  }

  .quick-action-tile__icon {
    inline-size: 32px;
    block-size: 32px;
  }
}

@media (max-width: 767px) {
  .quick-action-tile {
    min-height: 68px;
    padding: var(--jg-space-sm-plus) var(--jg-space-sm);
  }

  .quick-action-tile__inner {
    gap: var(--jg-space-xs);
  }

  .quick-action-tile__icon {
    inline-size: 32px;
    block-size: 32px;
  }

  :global(.t-dialog__ctx.mobile-quick-action-sheet .t-dialog__wrap) {
    align-items: flex-end;
    padding: 0;
  }

  :global(.t-dialog__ctx.mobile-quick-action-sheet .t-dialog__position) {
    align-items: flex-end;
    padding: 0;
  }

  :global(.t-dialog__ctx.mobile-quick-action-sheet .t-dialog) {
    max-width: 100%;
    margin: 0;
    border-radius: var(--jg-radius-panel) var(--jg-radius-panel) 0 0;
  }
}
</style>
