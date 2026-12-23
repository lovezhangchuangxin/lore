<script setup lang="ts">
import { ref } from "vue";

import DesktopWorkbench from "./DesktopWorkbench.vue";
import MobileWorkbench from "./MobileWorkbench.vue";
import { detectShellKind } from "../platform";
import { getWorkbenchRuntime } from "../runtime";

// Shell selection is fixed for the app session: desktop gets the three-column
// PC shell, Android/iOS get the page-stack mobile shell.
const shell = ref(detectShellKind());
const { SlotHoc } = getWorkbenchRuntime().slots;
</script>

<template>
  <SlotHoc name="app.root.wrapper">
    <DesktopWorkbench v-if="shell === 'desktop'" />
    <MobileWorkbench v-else />
  </SlotHoc>
</template>
