<script setup lang="ts">
type Action =
  | "edit"
  | "submit"
  | "withdraw"
  | "abandon"
  | "attest"
  | "confirm"
  | "return"
  | "increase";

export interface CashRestrictionEntryActionFlags {
  edit: boolean;
  submit: boolean;
  withdraw?: boolean;
  abandon?: boolean;
  attest: boolean;
  confirm: boolean;
  return: boolean;
}

withDefaults(defineProps<{
  actions: CashRestrictionEntryActionFlags;
  canAppend: boolean;
  canDeleteDraft?: boolean;
  showViewDetail?: boolean;
  witnessLabel: string;
  size?: "small" | "medium";
}>(), { size: "small", canDeleteDraft: false, showViewDetail: false });
const emit = defineEmits<{ select: [action: Action]; delete: []; "view-detail": [] }>();
</script>

<template>
  <div class="jg-responsive-actions">
    <t-button
      v-if="showViewDetail"
      :size="size"
      variant="text"
      theme="primary"
      @click="emit('view-detail')"
    >
      查看详情
    </t-button>
    <t-button
      v-if="actions.edit"
      :size="size"
      variant="text"
      @click="emit('select', 'edit')"
    >
      修改草稿
    </t-button>
    <t-popconfirm
      v-if="canDeleteDraft"
      theme="danger"
      content="确认删除此未提交草稿？删除后不可恢复。"
      @confirm="emit('delete')"
    >
      <t-button
        :size="size"
        variant="text"
        theme="danger"
      >
        删除草稿
      </t-button>
    </t-popconfirm>
    <t-popconfirm
      v-if="actions.abandon"
      theme="warning"
      content="确认放弃后，本单据状态将变更为「已放弃」，不可再编辑或提交，操作记录将留痕备查。"
      @confirm="emit('select', 'abandon')"
    >
      <t-button
        :size="size"
        variant="text"
        theme="danger"
      >
        放弃
      </t-button>
    </t-popconfirm>
    <t-button
      v-if="actions.submit"
      :size="size"
      variant="text"
      @click="emit('select', 'submit')"
    >
      提交
    </t-button>
    <t-button
      v-if="actions.withdraw"
      :size="size"
      variant="text"
      theme="warning"
      @click="emit('select', 'withdraw')"
    >
      撤回
    </t-button>
    <t-button
      v-if="actions.attest"
      :size="size"
      variant="text"
      @click="emit('select', 'attest')"
    >
      {{ witnessLabel }}
    </t-button>
    <t-button
      v-if="actions.confirm"
      :size="size"
      variant="text"
      @click="emit('select', 'confirm')"
    >
      财务确认
    </t-button>
    <t-button
      v-if="actions.return"
      :size="size"
      variant="text"
      theme="warning"
      @click="emit('select', 'return')"
    >
      退回修改
    </t-button>
    <t-button
      v-if="canAppend"
      :size="size"
      variant="text"
      @click="emit('select', 'increase')"
    >
      追加变化
    </t-button>
  </div>
</template>
