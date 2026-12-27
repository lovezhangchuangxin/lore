import { ref, type Ref } from "vue";

import type { ConfirmOptions, PromptOptions } from "./actions";

interface PromptState extends PromptOptions {
  readonly apply: (value: string) => Promise<boolean>;
}

interface ConfirmState extends ConfirmOptions {
  readonly apply: () => Promise<boolean>;
}

/** Shared modal prompt / confirm state for desktop and mobile workbenches. */
export function useEntryDialogs(uncertain?: Readonly<Ref<boolean>>) {
  const prompt = ref<PromptState | null>(null);
  const confirm = ref<ConfirmState | null>(null);
  const dialogBusy = ref(false);

  function askPrompt(options: PromptOptions, apply: (value: string) => Promise<boolean>): void {
    prompt.value = { ...options, apply };
  }

  function cancelPrompt(): void {
    if (!dialogBusy.value) prompt.value = null;
  }

  async function submitPrompt(value: string): Promise<void> {
    const current = prompt.value;
    if (!current || dialogBusy.value) return;
    dialogBusy.value = true;
    try {
      if (((await current.apply(value)) || uncertain?.value) && prompt.value === current) {
        prompt.value = null;
      }
    } finally {
      dialogBusy.value = false;
    }
  }

  function askConfirm(options: ConfirmOptions, apply: () => Promise<boolean>): void {
    confirm.value = { ...options, apply };
  }

  function cancelConfirm(): void {
    if (!dialogBusy.value) confirm.value = null;
  }

  async function submitConfirm(): Promise<void> {
    const current = confirm.value;
    if (!current || dialogBusy.value) return;
    dialogBusy.value = true;
    try {
      if (((await current.apply()) || uncertain?.value) && confirm.value === current) {
        confirm.value = null;
      }
    } finally {
      dialogBusy.value = false;
    }
  }

  return {
    prompt,
    confirm,
    dialogBusy,
    askPrompt,
    cancelPrompt,
    submitPrompt,
    askConfirm,
    cancelConfirm,
    submitConfirm,
  };
}
