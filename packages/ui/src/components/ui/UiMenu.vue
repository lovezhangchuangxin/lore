<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

import UiButton from "./UiButton.vue";
import UiIcon from "./UiIcon.vue";
import UiIconButton from "./UiIconButton.vue";
import { isImeComposing } from "../../ime";
import type { IconName } from "../../icons";
import type { MenuItem } from "./menu";

const props = withDefaults(
  defineProps<{
    items: readonly MenuItem[];
    /** A large list can mount one menu on demand beside its existing trigger. */
    anchor?: HTMLButtonElement;
    label: string;
    title?: string;
    icon?: IconName;
    text?: string;
    align?: "start" | "end";
    buttonVariant?: "secondary" | "ghost";
    size?: "sm" | "md";
    disabled?: boolean;
  }>(),
  {
    align: "start",
    buttonVariant: "ghost",
    size: "md",
    disabled: false,
  },
);

const emit = defineEmits<{ select: [id: string]; close: [] }>();
const open = ref(false);
const menuEl = ref<HTMLElement | null>(null);
const triggerIcon = ref<InstanceType<typeof UiIconButton> | null>(null);
const triggerButton = ref<InstanceType<typeof UiButton> | null>(null);
const menuStyle = ref<Record<string, string>>({});

function triggerEl(): HTMLButtonElement | null {
  if (props.anchor) return props.anchor;
  return props.text ? (triggerButton.value?.el ?? null) : (triggerIcon.value?.el ?? null);
}

function menuItems(): HTMLButtonElement[] {
  return Array.from(
    menuEl.value?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? [],
  );
}

function place(): void {
  const trigger = triggerEl();
  const menu = menuEl.value;
  if (!trigger || !menu) return;
  const rect = trigger.getBoundingClientRect();
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  const margin = 8;
  const gap = 5;
  let left = props.align === "end" ? rect.right - width : rect.left;
  left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));
  let top = rect.bottom + gap;
  if (top + height > window.innerHeight - margin && rect.top - height - gap >= margin) {
    top = rect.top - height - gap;
  }
  menuStyle.value = { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` };
}

defineExpose({ place });

async function show(focusFirst: boolean): Promise<void> {
  if (props.disabled || !props.items.some((item) => !item.disabled)) return;
  open.value = true;
  await nextTick();
  place();
  if (focusFirst) menuItems()[0]?.focus();
}

function close(restoreFocus: boolean): void {
  if (!open.value) return;
  open.value = false;
  if (restoreFocus) triggerEl()?.focus();
  emit("close");
}

function toggle(): void {
  if (open.value) close(false);
  else void show(true);
}

function choose(item: MenuItem): void {
  if (props.disabled || item.disabled) return;
  close(true);
  emit("select", item.id);
}

function onTriggerKeydown(event: KeyboardEvent): void {
  if (isImeComposing(event)) return;
  if (open.value && event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    close(true);
    return;
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  void show(true);
}

function onMenuKeydown(event: KeyboardEvent): void {
  if (isImeComposing(event)) return;
  const items = menuItems();
  if (items.length === 0) return;
  const current = items.indexOf(document.activeElement as HTMLButtonElement);
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    close(true);
    return;
  }
  if (event.key === "Tab") {
    // Focus the trigger before the browser performs Tab's default action, so
    // focus moves to the control after the trigger rather than the document.
    close(true);
    return;
  }
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const next =
      event.key === "ArrowDown"
        ? (current + 1 + items.length) % items.length
        : (current - 1 + items.length) % items.length;
    items[next]?.focus();
    return;
  }
  if (event.key === "Home" || event.key === "End") {
    event.preventDefault();
    (event.key === "Home" ? items[0] : items[items.length - 1])?.focus();
    return;
  }
  if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
    const letter = event.key.toLocaleLowerCase();
    const match = items.find((item) =>
      item.textContent?.trim().toLocaleLowerCase().startsWith(letter),
    );
    if (match) {
      event.preventDefault();
      match.focus();
    }
  }
}

function onMenuFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget;
  if (next instanceof Node && (menuEl.value?.contains(next) || triggerEl()?.contains(next))) {
    return;
  }
  close(false);
}

function onOutsidePointer(event: PointerEvent): void {
  const target = event.target;
  if (!(target instanceof Node)) return;
  if (menuEl.value?.contains(target) || triggerEl()?.contains(target)) return;
  close(false);
}

function onViewportChange(event?: Event): void {
  if (
    event?.type === "scroll" &&
    event.target instanceof Node &&
    menuEl.value?.contains(event.target)
  ) {
    return;
  }
  close(false);
}

onMounted(() => {
  if (props.anchor) void show(true);
});

watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) close(false);
  },
);

watch(open, (isOpen) => {
  if (isOpen) {
    document.addEventListener("pointerdown", onOutsidePointer, true);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
  } else {
    document.removeEventListener("pointerdown", onOutsidePointer, true);
    window.removeEventListener("resize", onViewportChange);
    window.removeEventListener("scroll", onViewportChange, true);
  }
});

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onOutsidePointer, true);
  window.removeEventListener("resize", onViewportChange);
  window.removeEventListener("scroll", onViewportChange, true);
});
</script>

<template>
  <span v-if="!anchor" class="ui-menu-anchor">
    <UiIconButton
      v-if="!text"
      ref="triggerIcon"
      :label="label"
      :title="title ?? label"
      :size="size"
      :disabled="disabled"
      :active="open"
      aria-haspopup="menu"
      :aria-expanded="open"
      @click="toggle"
      @keydown="onTriggerKeydown"
    >
      <UiIcon v-if="icon" :name="icon" :size="size === 'sm' ? 16 : 18" />
    </UiIconButton>
    <UiButton
      v-else
      ref="triggerButton"
      :variant="buttonVariant"
      :size="size"
      :disabled="disabled"
      aria-haspopup="menu"
      :aria-expanded="open"
      @click="toggle"
      @keydown="onTriggerKeydown"
    >
      <UiIcon v-if="icon" :name="icon" :size="size === 'sm' ? 15 : 16" />
      <span>{{ text }}</span>
    </UiButton>
  </span>
  <Teleport to="body">
    <div
      v-if="open"
      ref="menuEl"
      class="ui-menu"
      role="menu"
      :aria-label="title ?? label"
      :style="menuStyle"
      @keydown="onMenuKeydown"
      @focusout="onMenuFocusOut"
    >
      <button
        v-for="item in items"
        :key="item.id"
        type="button"
        class="ui-menu-item"
        :class="{ 'is-danger': item.danger }"
        role="menuitem"
        tabindex="-1"
        :disabled="item.disabled"
        @click="choose(item)"
      >
        <UiIcon v-if="item.icon" :name="item.icon" :size="16" />
        <span>{{ item.label }}</span>
      </button>
    </div>
  </Teleport>
</template>
