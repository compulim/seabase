/**
 * Saves all changes made since the last checkpoint or restore.
 *
 * The symbol is shared via the global registry, so objects created by different copies of this package work together.
 */
const checkpoint: unique symbol = Symbol.for('@compulim/lastknowngood/checkpoint');

/**
 * Discards all changes made since the last checkpoint or restore.
 *
 * The symbol is shared via the global registry, so objects created by different copies of this package work together.
 */
const restore: unique symbol = Symbol.for('@compulim/lastknowngood/restore');

/**
 * Returns `true` if there are changes since the last checkpoint or restore.
 *
 * The symbol is shared via the global registry, so objects created by different copies of this package work together.
 */
const hasChanges: unique symbol = Symbol.for('@compulim/lastknowngood/hasChanges');

/**
 * Returns `true` if the object is locked.
 *
 * The symbol is shared via the global registry, so objects created by different copies of this package work together.
 */
const isLocked: unique symbol = Symbol.for('@compulim/lastknowngood/isLocked');

/**
 * Disallows modifications, `checkpoint()`, and `restore()`.
 *
 * The symbol is shared via the global registry, so objects created by different copies of this package work together.
 */
const lock: unique symbol = Symbol.for('@compulim/lastknowngood/lock');

/**
 * Allows modifications, `checkpoint()`, and `restore()`.
 *
 * The symbol is shared via the global registry, so objects created by different copies of this package work together.
 */
const unlock: unique symbol = Symbol.for('@compulim/lastknowngood/unlock');

export { checkpoint, hasChanges, isLocked, lock, restore, unlock };
