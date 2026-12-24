<script setup lang="ts">
import { computed } from "vue";

import { actionsFor, type EntryTarget } from "../../workbench/actions";
import UiMenu from "../ui/UiMenu.vue";
import type { MenuItem } from "../ui/menu";

const props = defineProps<{ target: EntryTarget }>();
const emit = defineEmits<{ action: [target: EntryTarget, actionId: string] }>();

const items = computed<readonly MenuItem[]>(() => actionsFor(props.target));
</script>

<template>
  <UiMenu
    label="更多操作"
    :title="`更多操作：${target.title}`"
    icon="more-horizontal"
    size="sm"
    :items="items"
    @select="emit('action', target, $event)"
  />
</template>
