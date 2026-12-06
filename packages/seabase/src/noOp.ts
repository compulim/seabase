// This file keeps all dummy flywheels and no-ops.

const EMPTY_ITERATOR: IterableIterator<never> = {
  [Symbol.iterator]() {
    return this;
  },
  next(): IteratorResult<never> {
    return { done: true, value: undefined };
  }
};

const EMPTY_SET: ReadonlySet<never> = Object.freeze(new Set<never>());

export { EMPTY_ITERATOR, EMPTY_SET };
