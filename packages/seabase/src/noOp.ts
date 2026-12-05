// This file keeps all dummy flywheels and no-ops.

export const EMPTY_ITERATOR: IterableIterator<never> = {
  [Symbol.iterator]() {
    return this;
  },
  next(): IteratorResult<never> {
    return { done: true, value: undefined };
  }
};
