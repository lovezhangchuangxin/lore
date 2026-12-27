<script setup lang="ts">
import { computed } from "vue";
import type { SafActions } from "@loreapp/host";

import { actionsFor, type EntryActionGroup, type EntryTarget } from "../../workbench/actions";
import UiIcon from "../ui/UiIcon.vue";
import UiIconButton from "../ui/UiIconButton.vue";

const props = defineProps<{
  target: EntryTarget;
  busy: boolean;
  allowed?: SafActions;
  hasFiles: boolean;
}>();
const emit = defineEmits<{ action: [target: EntryTarget, group: EntryActionGroup] }>();
const create = computed(() => actionsFor(props.target, props.allowed, "files"));
const manage = computed(() => actionsFor(props.target, props.allowed, "manage"));
</script>

<template>
  <UiIconButton
    v-if="hasFiles && create.length"
    :label="allowed ? '新建' : '新建或导入'"
    class="lore-library-add"
    aria-haspopup="dialog"
    :disabled="busy"
    @click="emit('action', target, 'files')"
  >
    <UiIcon name="plus" :size="24" />
  </UiIconButton>
  <UiIconButton
    v-if="manage.length"
    :disabled="busy"
    aria-haspopup="dialog"
    :label="target.kind === 'book' ? '书操作' : '更多操作：' + target.title"
    @click="emit('action', target, 'manage')"
  >
    <UiIcon name="more-horizontal" :size="23" />
  </UiIconButton>
</template>
