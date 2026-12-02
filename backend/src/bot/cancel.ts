/**
 * Cooperative cancellation registry and AbortSignal helpers for long-running
 * media downloads and ffmpeg/sharp conversions (.ig, .tt, .ttm, .sw, .hd, .sa, .rr, .s, etc.).
 */

export class CancelledError extends Error {
  readonly code = "ABORT_ERR";

  constructor(command?: string) {
    super(command ? `Proses ${command} dibatalkan.` : "Proses dibatalkan.");
    this.name = "AbortError";
  }
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; code?: string };
  return (
    err instanceof CancelledError ||
    e.name === "AbortError" ||
    e.code === "ABORT_ERR"
  );
}

export function combineAbortSignals(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return externalSignal
    ? AbortSignal.any([externalSignal, timeoutSignal])
    : timeoutSignal;
}

export function throwIfAborted(signal?: AbortSignal, command?: string): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new CancelledError(command);
  }
}

export async function sleepAbortable(
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  throwIfAborted(signal);
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new CancelledError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface ActiveConvertTask {
  id: number;
  chatId: string;
  senderId: string;
  command: string;
  controller: AbortController;
  startedAt: number;
}

export class ActiveTaskRegistry {
  private nextId = 1;
  private tasks = new Map<number, ActiveConvertTask>();

  register(chatId: string, senderId: string, command: string): ActiveConvertTask {
    const task: ActiveConvertTask = {
      id: this.nextId++,
      chatId,
      senderId,
      command,
      controller: new AbortController(),
      startedAt: Date.now(),
    };
    this.tasks.set(task.id, task);
    return task;
  }

  unregister(id: number): void {
    this.tasks.delete(id);
  }

  has(id: number): boolean {
    return this.tasks.has(id);
  }

  activeCount(): number {
    return this.tasks.size;
  }

  hasAnyInChat(chatId: string): boolean {
    for (const task of this.tasks.values()) {
      if (task.chatId === chatId) return true;
    }
    return false;
  }

  /**
   * Cancels matching active conversion/download tasks and removes them from the registry.
   * - `cancelAllChats` (owner `.cancel all`): cancels every active task across all chats.
   * - `canCancelOthers` (DM, group admin, or owner): cancels all active tasks in `chatId`.
   * - Otherwise (regular group member): cancels only tasks started by `senderId` in `chatId`.
   */
  cancelFor(
    chatId: string,
    senderId: string,
    options: { canCancelOthers: boolean; cancelAllChats?: boolean },
  ): ActiveConvertTask[] {
    const cancelled: ActiveConvertTask[] = [];
    for (const [id, task] of this.tasks.entries()) {
      const match = options.cancelAllChats
        ? true
        : task.chatId === chatId &&
          (options.canCancelOthers || task.senderId === senderId);
      if (match) {
        this.tasks.delete(id);
        cancelled.push(task);
      }
    }
    for (const task of cancelled) {
      if (!task.controller.signal.aborted) {
        task.controller.abort(new CancelledError(task.command));
      }
    }
    return cancelled;
  }
}
