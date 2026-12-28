<script setup lang="ts">
import type { IconName } from "../../icons";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

withDefaults(
  defineProps<{
    label: string;
    description?: string;
    icon?: IconName;
    active?: boolean;
    actionLabel?: string;
    actionDisabled?: boolean;
    actionTitle?: string;
    actionIcon?: IconName;
  }>(),
  {
    active: false,
    actionLabel: "",
    actionTitle: "",
    actionIcon: "more-horizontal",
  },
);

const emit = defineEmits<{ select: []; action: [] }>();
</script>

<template>
  <li class="lore-mobile-row">
    <button
      type="button"
      class="lore-mobile-entry"
      :class="{ active }"
      :aria-description="description"
      :aria-current="active ? 'page' : undefined"
      @click="emit('select')"
    >
      <UiIcon v-if="icon" class="lore-mobile-row-icon" :name="icon" :size="18" />
      <span class="lore-mobile-row-label">{{ label }}</span>
    </button>
    <UiIconButton
      v-if="actionLabel"
      :label="actionLabel"
      :disabled="actionDisabled"
      :opens-dialog="actionIcon === 'more-horizontal'"
      :title="actionTitle || actionLabel"
      @click="emit('action')"
    >
      <UiIcon :name="actionIcon" :size="18" />
    </UiIconButton>
  </li>
</template>
