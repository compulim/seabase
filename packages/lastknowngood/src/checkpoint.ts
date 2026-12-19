import {
  checkpoint as checkpointSymbol,
  hasChanges as hasChangesSymbol,
  isLocked as isLockedSymbol,
  lock as lockSymbol,
  restore as restoreSymbol,
  unlock as unlockSymbol
} from './symbol.ts';

/** Object which supports checkpoint and restore, i.e. created by any copies of the `lastknowngood` package. */
type CheckpointTarget = {
  readonly [checkpointSymbol]: () => void;
  readonly [hasChangesSymbol]: () => boolean;
  readonly [isLockedSymbol]: () => boolean;
  readonly [lockSymbol]: () => void;
  readonly [restoreSymbol]: () => void;
  readonly [unlockSymbol]: () => void;
};

function invoke<S extends keyof CheckpointTarget>(
  target: unknown,
  symbol: S,
  name: string
): ReturnType<CheckpointTarget[S]> {
  const operation =
    target !== null && (typeof target === 'object' || typeof target === 'function')
      ? (target as Partial<CheckpointTarget>)[symbol]
      : undefined;

  if (typeof operation !== 'function') {
    throw new TypeError(`Cannot ${name}, the object is not created by the "lastknowngood" package.`);
  }

  return operation.call(target) as ReturnType<CheckpointTarget[S]>;
}

/**
 * Saves all changes made since the last checkpoint or restore, only the last checkpoint is kept.
 *
 * Throws `TypeError` if the object is locked, or is not created by the `lastknowngood` package.
 */
function checkpoint(target: CheckpointTarget): void {
  invoke(target, checkpointSymbol, 'checkpoint');
}

/**
 * Returns `true` if there are changes since the last checkpoint or restore, i.e. `lock()` will throw.
 *
 * Changes which were reverted manually are still changes, e.g. adding a value then deleting it.
 *
 * Throws `TypeError` if the object is not created by the `lastknowngood` package.
 */
function hasChanges(target: CheckpointTarget): boolean {
  return invoke(target, hasChangesSymbol, 'check changes');
}

/**
 * Returns `true` if the object is locked.
 *
 * Throws `TypeError` if the object is not created by the `lastknowngood` package.
 */
function isLocked(target: CheckpointTarget): boolean {
  return invoke(target, isLockedSymbol, 'check lock');
}

/**
 * Disallows modifications, `checkpoint()`, and `restore()` until `unlock()` is called. Calling it on a locked object is
 * no-op.
 *
 * Throws `TypeError` if there are changes since the last checkpoint or restore, or the object is not created by the
 * `lastknowngood` package.
 */
function lock(target: CheckpointTarget): void {
  invoke(target, lockSymbol, 'lock');
}

/**
 * Discards all changes made since the last checkpoint or restore. Without a checkpoint, restores to the content passed
 * to the constructor.
 *
 * Throws `TypeError` if the object is locked, or is not created by the `lastknowngood` package.
 */
function restore(target: CheckpointTarget): void {
  invoke(target, restoreSymbol, 'restore');
}

/**
 * Allows modifications, `checkpoint()`, and `restore()`. Objects are unlocked initially, calling it on an unlocked
 * object is no-op.
 *
 * Throws `TypeError` if the object is not created by the `lastknowngood` package.
 */
function unlock(target: CheckpointTarget): void {
  invoke(target, unlockSymbol, 'unlock');
}

export { checkpoint, hasChanges, isLocked, lock, restore, unlock, type CheckpointTarget };
