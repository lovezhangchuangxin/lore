import type { FlushResult } from "@loreapp/kernel";

export interface ExitGateOptions {
  /** Ask the kernel to write every pending edit. */
  flush(): Promise<FlushResult>;
  /** Freeze new edits after a successful flush; return an unlock for finish failures. */
  lock?(): () => void;
  /** Runs once at the start of a new exit attempt. */
  onStart(): void;
  /** Flushing was refused; the shell stays open and shows `reason`. */
  onRefused(reason: string): void;
  /** Flushing threw, or the final action after a successful flush failed. */
  onError(message: string, error: unknown): void;
}

export interface ExitGate {
  /**
   * Flush once, then run `finish` only when every edit was written. Calls made
   * while an attempt is in flight share it, so repeated close/exit triggers
   * cannot save or close the app twice.
   */
  request(finish: () => Promise<void>, finishError?: string): Promise<boolean>;
}

function notify(callback: () => void): void {
  try {
    callback();
  } catch (error) {
    console.error("[lore:ui] exit gate callback failed", error);
  }
}

export function createExitGate(options: ExitGateOptions): ExitGate {
  let current: Promise<boolean> | null = null;

  async function attempt(finish: () => Promise<void>, finishError: string): Promise<boolean> {
    notify(options.onStart);
    let result: FlushResult;
    try {
      result = await options.flush();
    } catch (error) {
      notify(() => options.onError("退出前保存失败", error));
      return false;
    }
    if (!result.ok) {
      notify(() => options.onRefused(result.reason));
      return false;
    }
    let unlock: (() => void) | undefined;
    try {
      unlock = options.lock?.();
    } catch (error) {
      notify(() => options.onError("退出前锁定失败", error));
      return false;
    }
    try {
      await finish();
      return true;
    } catch (error) {
      try {
        unlock?.();
      } catch (unlockError) {
        console.error("[lore:ui] exit unlock failed", unlockError);
      }
      notify(() => options.onError(finishError, error));
      return false;
    }
  }

  return {
    request(finish, finishError = "退出应用失败") {
      if (current !== null) {
        return current;
      }
      const pending = attempt(finish, finishError);
      current = pending;
      void pending.finally(() => {
        if (current === pending) {
          current = null;
        }
      });
      return pending;
    },
  };
}
