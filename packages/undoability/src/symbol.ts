/**
 * Saves all changes made since the last checkpoint or restore, returns `true` if there were changes, otherwise, `false`.
 *
 * The symbol is shared via the global registry, so multiple copies of this package and other libraries can implement
 * or consume the same protocol.
 */
const checkpoint: unique symbol = Symbol.for('undoability.checkpoint');

/**
 * Discards all changes made since the last checkpoint or restore, returns `true` if there were changes, otherwise, `false`.
 *
 * The symbol is shared via the global registry, so multiple copies of this package and other libraries can implement
 * or consume the same protocol.
 */
const restore: unique symbol = Symbol.for('undoability.restore');

export { checkpoint, restore };
