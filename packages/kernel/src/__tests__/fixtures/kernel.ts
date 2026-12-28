import { Kernel, type KernelErrorReport, type KernelOptions } from "../../index";

declare module "@loreapp/ui-slots" {
  interface SlotMap {
    "test.list": { kind: "list"; props: { label: string } };
  }
}

export function setupKernel(options: Omit<KernelOptions, "onError"> = {}) {
  const reports: KernelErrorReport[] = [];
  const kernel = new Kernel({ onError: (report) => reports.push(report), ...options });
  kernel.ctx.slots.declare("test.list", "list");
  return { kernel, reports };
}
