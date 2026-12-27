import type { MockArgs, MockRecoveryLog, MockEmitter } from "./types";
import { FIRST_VERSION } from "./books";
import type { MockDisk } from "./disk";
import { draftKey, isChapterPath, persistRecovery, recoveryKey, titleFromContent } from "./disk";
import type { MockRecovery } from "./recovery";

export function installEvents(disk: MockDisk, { archive }: MockRecovery) {
  const {
    state,
    files,
    providerIds,
    providerIdentity,
    overlayFor,
    overlays,
    metas,
    updateNode,
    metaFor,
    persistDisk,
    nextSequence,
  } = disk;
  const callbacks = new Map<number, (payload: unknown) => void>();
  let nextCallback = 1;
  const eventListeners = new Map<number, { event: string; handler: number }>();
  let nextEventId = 1;
  const appListeners = new Map<string, Set<number>>();
  const channelIndices = new Map<number, number>();

  const emitPluginEvent = (event: string, payload: unknown = null): void => {
    for (const [id, listener] of Array.from(eventListeners)) {
      if (listener.event !== event) {
        continue;
      }
      callbacks.get(listener.handler)?.({ event, id, payload });
    }
  };

  const emitBackButton = (): void => {
    for (const channelId of Array.from(appListeners.get("back-button") ?? [])) {
      const index = channelIndices.get(channelId) ?? 0;
      channelIndices.set(channelId, index + 1);
      callbacks.get(channelId)?.({ index, message: { canGoBack: false } });
    }
  };

  const emitter: MockEmitter = {
    providerIdentity,
    windowClose(times = 1) {
      for (let index = 0; index < times; index += 1) {
        emitPluginEvent("tauri://close-requested");
      }
    },
    appQuit(times = 1) {
      for (let index = 0; index < times; index += 1) {
        emitPluginEvent("lore://quit-requested");
      }
    },
    backButton(times = 1) {
      for (let index = 0; index < times; index += 1) {
        emitBackButton();
      }
    },
    externalWrite(input) {
      const { vaultPath, relPath } = input;
      const replaced = state.deleted.includes(relPath);
      if (replaced) {
        const key = recoveryKey(vaultPath, relPath);
        providerIds.delete(key);
        state.deleted = state.deleted.filter((path) => path !== relPath);
      }
      overlayFor(vaultPath)[relPath] = input.content;
      updateNode(relPath, { title: titleFromContent(relPath, input.content) });
      const previous = metaFor(vaultPath, relPath);
      const saf = vaultPath.startsWith("content://");
      const hash =
        saf && input.content === files[relPath]?.content
          ? FIRST_VERSION.hash
          : nextSequence().toString(16).padStart(64, "e");
      const fileKey = replaced && previous.fileKey ? hash : previous.fileKey;
      metas[vaultPath]![relPath] = {
        mtimeMs: saf ? 0 : previous.mtimeMs + 500,
        hash,
        fileKey,
      };
      if (replaced) updateNode(relPath, { entryKey: fileKey });
      persistDisk();
      if (input.emit !== false) {
        emitPluginEvent("lore://vault-changed", {
          vaultPath: input.vaultPath,
          changes: [{ relPath: input.relPath, kind: "modified" }],
        });
      }
    },
    externalDelete(input) {
      if (!state.deleted.includes(input.relPath)) {
        state.deleted.push(input.relPath);
      }
      const overlay = overlays[input.vaultPath];
      if (overlay) {
        delete overlay[input.relPath];
      }
      persistDisk();
      if (input.emit !== false) {
        emitPluginEvent("lore://vault-changed", {
          vaultPath: input.vaultPath,
          changes: [{ relPath: input.relPath, kind: "deleted" }],
        });
      }
    },
    vaultChanged(event) {
      emitPluginEvent("lore://vault-changed", event);
    },
    seedRecovery(input) {
      const log: MockRecoveryLog = {
        version: input.version ?? (input.vaultPath.startsWith("content://") ? 1 : 4),
        baseline: metaFor(input.vaultPath, input.relPath),
        providerIdentity: providerIdentity(input.vaultPath, input.relPath),
        relPath: input.relPath,
        kind: input.kind ?? (isChapterPath(input.relPath) ? "chapter" : "document"),
        content: input.content,
        savedAtMs: input.savedAtMs ?? Date.now(),
        deviceId: input.deviceId ?? state.deviceId,
        deviceName: input.deviceName ?? state.deviceName,
      };
      const key = draftKey(input.vaultPath, input.relPath);
      if (input.slot === "archive") archive(key, log);
      else state.recovery[input.slot === "pending" ? key + "\u0000pending" : key] = log;
      persistRecovery(state.recovery);
    },
  };

  const removeEventListener = (eventId: number): void => {
    const listener = eventListeners.get(eventId);
    if (!listener) {
      return;
    }
    eventListeners.delete(eventId);
    callbacks.delete(listener.handler);
  };

  const windowMocks = window as unknown as {
    __loreMockEmit: MockEmitter;
    __TAURI_EVENT_PLUGIN_INTERNALS__: {
      unregisterListener(event: string, eventId: number): void;
    };
  };
  windowMocks.__loreMockEmit = emitter;
  windowMocks.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener(_event: string, eventId: number) {
      removeEventListener(eventId);
    },
  };
  return {
    callbacks: {
      transformCallback: (callback: (payload: unknown) => void, once = false) => {
        const id = nextCallback;
        nextCallback += 1;
        callbacks.set(id, (payload) => {
          if (once) {
            callbacks.delete(id);
          }
          callback(payload);
        });
        return id;
      },
      unregisterCallback: (id: number) => {
        callbacks.delete(id);
      },
    },
    commands: {
      "plugin:event|listen"(args: MockArgs) {
        const eventId = nextEventId;
        nextEventId += 1;
        eventListeners.set(eventId, {
          event: String(args.event),
          handler: Number(args.handler),
        });
        return eventId;
      },
      "plugin:event|unlisten"(args: MockArgs) {
        removeEventListener(Number(args.eventId));
        return undefined;
      },
      "plugin:app|register_listener"(args: MockArgs) {
        const event = String(args.event);
        const handler = args.handler as { id?: unknown } | undefined;
        const channelId = Number(handler?.id);
        if (Number.isFinite(channelId)) {
          const ids = appListeners.get(event) ?? new Set<number>();
          ids.add(channelId);
          appListeners.set(event, ids);
        }
        return undefined;
      },
      "plugin:app|remove_listener"(args: MockArgs) {
        const event = String(args.event);
        const channelId = Number(args.channelId);
        appListeners.get(event)?.delete(channelId);
        channelIndices.delete(channelId);
        callbacks.delete(channelId);
        return undefined;
      },
    },
  };
}
