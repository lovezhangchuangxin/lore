<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { getWorkbenchRuntime } from "../../runtime";
import { actionsFor, type EntryTarget } from "../../workbench/actions";
import UiMenu from "../ui/UiMenu.vue";
import type { MenuItem } from "../ui/menu";

const props = defineProps<{ target: EntryTarget; anchor?: HTMLButtonElement }>();
const emit = defineEmits<{ action: [target: EntryTarget, actionId: string]; close: [] }>();

const { entryActionsDisabled, tree } = getWorkbenchRuntime().workbench;
const items = computed<readonly MenuItem[]>(() => actionsFor(props.target));
const menu = ref<InstanceType<typeof UiMenu> | null>(null);
// A sibling may have moved without invalidating the open leaf menu.
if (props.anchor) watch(tree, () => menu.value?.place(), { flush: "post" });
</script>

<template>
  <UiMenu
    ref="menu"
    :anchor="anchor"
    label="更多操作"
    :title="`更多操作：${target.title}`"
    icon="more-horizontal"
    size="sm"
    :disabled="entryActionsDisabled"
    :items="items"
    @close="emit('close')"
    @select="emit('action', target, $event)"
  />
</template>
