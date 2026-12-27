<script setup lang="ts">
import { computed, inject, useSlots } from "vue";
import { routerKey, type RouteLocationRaw } from "vue-router";
import { useMobileShellHeader } from "../lib/mobile-shell-header";
import JgBusinessHelp from "./JgBusinessHelp.vue";

export interface JgPageHeaderProps {
  title: string;
  subtitle?: string;
  /** Backward-compatible alias for subtitle */
  description?: string;
  backTo?: RouteLocationRaw | null;
  backLabel?: string;
  helpTitle?: string;
  helpText?: string;
  helpTerm?: string;
}

const props = withDefaults(defineProps<JgPageHeaderProps>(), {
  subtitle: "",
  description: "",
  backTo: null,
  backLabel: "",
  helpTitle: "",
  helpText: "",
  helpTerm: ""
});

const emit = defineEmits<{
  back: [];
}>();

const router = inject(routerKey, null);
const slots = useSlots();

const resolvedSubtitle = computed(() => props.subtitle.trim() || props.description.trim());
const showBackButton = computed(() => Boolean(props.backTo || props.backLabel.trim()));
const resolvedBackLabel = computed(() => props.backLabel.trim() || "返回");
const resolvedHelpTitle = computed(() => props.helpTitle.trim() || undefined);
const resolvedHelpText = computed(() => props.helpText.trim() || undefined);
const resolvedHelpTerm = computed(() => props.helpTerm.trim() || undefined);
const hasInlineHelp = computed(() => Boolean(resolvedHelpText.value || resolvedHelpTerm.value));
const hasMobileVisibleHelp = computed(() => Boolean(hasInlineHelp.value || slots.help));
const isMobileHeaderSrOnly = computed(() => !slots.actions && !hasMobileVisibleHelp.value);

function handleBack() {
  emit("back");
  if (props.backTo && router) {
    void router.push(props.backTo);
  }
}

useMobileShellHeader(() => ({
  title: props.title,
  backTo: props.backTo,
  backLabel: props.backLabel.trim(),
  hasBack: showBackButton.value,
  onBack: !props.backTo && props.backLabel.trim() ? handleBack : null,
  priority: 10
}));
</script>

<template>
  <header
    class="jg-page-header"
    :class="{ 'jg-page-header--sr-only-mobile': isMobileHeaderSrOnly }"
  >
    <div class="jg-page-header__layout">
      <div
        class="jg-page-header__main"
        :class="{ 'jg-page-header__main--mobile-sr-only': !hasMobileVisibleHelp }"
      >
        <t-button
          v-if="showBackButton"
          class="jg-page-header__back"
          variant="outline"
          size="medium"
          @click="handleBack"
        >
          {{ resolvedBackLabel }}
        </t-button>
        <div class="jg-page-header__copy">
          <div class="jg-page-header__title-row">
            <h1>{{ title }}</h1>
            <slot name="help">
              <JgBusinessHelp
                v-if="hasInlineHelp"
                class="jg-page-header__help"
                :title="resolvedHelpTitle"
                :text="resolvedHelpText"
                :term="resolvedHelpTerm"
                :label="title"
                placement="bottom-left"
              />
            </slot>
          </div>
          <p v-if="resolvedSubtitle">
            {{ resolvedSubtitle }}
          </p>
        </div>
      </div>
      <div
        v-if="$slots.actions"
        class="jg-page-header__actions"
      >
        <slot name="actions" />
      </div>
    </div>
  </header>
</template>

<style scoped>
.jg-page-header {
  min-width: 0;
  container-name: jg-page-header;
  container-type: inline-size;
}

.jg-page-header__layout {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--jg-space-lg);
}

.jg-page-header__main {
  display: flex;
  align-items: center;
  flex: 1 1 240px;
  flex-wrap: wrap;
  gap: var(--jg-space-md);
  min-width: 0;
  max-width: 100%;
}

.jg-page-header__copy {
  min-width: 0;
}

.jg-page-header__title-row {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--jg-space-xs);
  min-width: 0;
}

.jg-page-header__title-row :deep(.jg-business-help) {
  width: 36px;
  min-width: 36px;
  height: 36px;
  min-height: 36px;
  margin-left: 0;
}

.jg-page-header h1,
.jg-page-header p {
  max-inline-size: var(--jg-layout-readable-line);
  margin: 0;
}

.jg-page-header h1 {
  color: var(--jg-color-text-primary);
  font-size: var(--jg-font-size-page-title);
  font-weight: var(--jg-font-weight-semibold);
  line-height: var(--jg-line-height-title);
  letter-spacing: var(--jg-letter-spacing-title);
  text-wrap: balance;
}

.jg-page-header p {
  margin-top: var(--jg-space-xs);
  color: var(--jg-color-text-tertiary);
  font-size: var(--jg-font-size-body);
  line-height: var(--jg-line-height-body);
}

.jg-page-header__actions {
  display: flex;
  flex: 0 1 auto;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--jg-space-sm);
  max-width: 100%;
}

@container jg-page-header (max-width: 720px) {
  .jg-page-header__layout {
    align-items: stretch;
    flex-direction: column;
    gap: var(--jg-space-md);
  }

  .jg-page-header__main {
    flex: 0 1 auto;
  }

  .jg-page-header__actions {
    width: 100%;
  }
}

@media (max-width: 767px) {
  .jg-page-header--sr-only-mobile {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: 0;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }

  .jg-page-header__layout {
    align-items: stretch;
    flex-direction: column;
    gap: var(--jg-space-sm);
  }

  .jg-page-header__main {
    flex: 0 1 auto;
  }

  .jg-page-header__main--mobile-sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: 0;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }

  .jg-page-header h1 {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: 0;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }

  .jg-page-header p,
  .jg-page-header__back {
    display: none;
  }

  .jg-page-header__actions {
    width: 100%;
  }
}
</style>
