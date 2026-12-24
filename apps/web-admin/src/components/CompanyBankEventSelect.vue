<script setup lang="ts">
import {ref,watch,onBeforeUnmount} from "vue";
import {fetchCompanyBankEvents} from "../api/contract-proxy-execution.api";
import {formatUnknownApiError} from "../api/error-message";
import JgBusinessRecordLink from "./JgBusinessRecordLink.vue";
const props=defineProps<{projectId:string;modelValue?:string}>(),emit=defineEmits<{"update:modelValue":[string]}>();
const options=ref<Array<{value:string;label:string}>>([]),error=ref("");let sequence=0;
async function load(){const current=++sequence;options.value=[];error.value="";if(!props.projectId)return;try{const result=await fetchCompanyBankEvents(props.projectId);if(current===sequence)options.value=result;}catch(e){if(current===sequence)error.value=formatUnknownApiError(e,"银行流水候选读取失败");}}
watch(()=>props.projectId,()=>{emit("update:modelValue","");void load();},{immediate:true});onBeforeUnmount(()=>{sequence++;});
</script>
<template>
  <div class="company-bank-event-select">
    <span class="company-bank-event-select__label">已核验银行流水</span>
    <t-select
      :value="modelValue"
      :options="options"
      filterable
      clearable
      placeholder="选择本次实际收付，避免重复登记"
      @change="emit('update:modelValue',String($event??''))"
    />
    <div class="company-bank-event-select__actions">
      <JgBusinessRecordLink
        :new-tab="true"
        :to="{path:'/资金执行案件',query:{projectId},hash:'#银行流水核验'}"
        appearance="button-text"
        label="没有候选？提交银行流水核验"
      />
      <t-button
        variant="text"
        @click="load"
      >
        刷新银行流水
      </t-button>
    </div>
    <t-alert
      v-if="error"
      theme="error"
      :message="error"
    />
  </div>
</template>

<style scoped>
.company-bank-event-select {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--jg-space-xs);
  min-width: 0;
}
.company-bank-event-select__label {
  color: var(--jg-color-text-secondary);
  font-size: var(--jg-font-size-meta);
  font-weight: var(--jg-font-weight-medium);
}
.company-bank-event-select__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  min-width: 0;
}
</style>
