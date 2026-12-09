import { createUndoableArray, type UndoableArray } from '@compulim/undoability';
import assertCustomPropertyElement from './assertion/immediate/assertCustomPropertyElement.ts';

type CustomPropertyValue = boolean | number | string;

type CustomPropertyArray = {
  /** Internal undoable array, writes are not validated, use `[Symbol.checkpoint]()` or `[Symbol.restore]()` on it. */
  readonly array: UndoableArray<CustomPropertyValue>;
  /** Exposed to userland, writes are validated immediately and atomically. */
  readonly exposed: CustomPropertyValue[];
};

type CustomPropertyArrayState = {
  readonly array: UndoableArray<CustomPropertyValue>;
  readonly key: string;
  readonly onWrite: () => void;
};

type Mutator = (this: unknown, ...args: unknown[]) => unknown;

const MAX_ARRAY_LENGTH = 4294967295;

/** Reads the state of the exposed array, only available when read directly from the exposed array (not inherited). */
const STATE = Symbol('state');

/** Returns the array index of the key, or `-1` if the key is not an array index. */
function toIndex(key: string | symbol): number {
  if (typeof key !== 'string') {
    return -1;
  }

  const index = +key;

  // Canonical array index only, e.g. "01", "1e3", or "-0" are not array indices.
  return index < MAX_ARRAY_LENGTH && String(index >>> 0) === key ? index : -1;
}

function assertNoHoleAt(key: string, index: number, length: number): void {
  if (index > length) {
    throw new TypeError(
      `Value of "${key}" must not have holes, cannot write at index ${index} which is beyond length ${length}`
    );
  }
}

function assertLength(key: string, value: unknown, length: number): void {
  // Invalid lengths are rejected by the array natively, e.g. RangeError on -1.
  if (+(value as number) > length) {
    throw new TypeError(`Value of "${key}" must not have holes, cannot grow the length from ${length} to ${value}`);
  }
}

/**
 * Creates a mutator which validates the arguments, which will become new elements, before running the native method.
 *
 * Arguments between `start` (inclusive) and `end` (exclusive, capped by number of arguments if `Infinity`) are new
 * elements. Missing arguments are validated as `undefined`, e.g. `fill()` fills with `undefined`.
 *
 * The native method runs on the internal undoable array, transient states (e.g. holes during `splice()`) are not
 * observable, and the method never throws halfway through, so the call is atomic.
 */
function createMutator(native: Mutator, start: number, end: number): Mutator {
  const mutator = function (this: unknown, ...args: unknown[]): unknown {
    const state = (this as { readonly [STATE]?: CustomPropertyArrayState | undefined } | null | undefined)?.[STATE];

    if (!state) {
      // Not called on an exposed array, e.g. `Array.prototype.push.call(other, ...)`, behaves natively.
      return Reflect.apply(native, this, args);
    }

    const { array, key, onWrite } = state;

    onWrite();

    for (let index = start, { length } = args, stop = end === Infinity ? length : end; index < stop; index++) {
      assertCustomPropertyElement(key, args[index]);
    }

    return Reflect.apply(native, array, args);
  };

  Object.defineProperties(mutator, {
    length: { value: native.length },
    name: { value: native.name }
  });

  return mutator;
}

const { copyWithin, fill, pop, push, reverse, shift, sort, splice, unshift } = Array.prototype as unknown as Record<
  string,
  Mutator
>;

/** Methods which modify the array in-place, other methods (e.g. `map()`) return new plain arrays. */
const MUTATORS: ReadonlyMap<PropertyKey, Mutator> = new Map([
  ['copyWithin', createMutator(copyWithin!, 0, 0)],
  ['fill', createMutator(fill!, 0, 1)],
  ['pop', createMutator(pop!, 0, 0)],
  ['push', createMutator(push!, 0, Infinity)],
  ['reverse', createMutator(reverse!, 0, 0)],
  ['shift', createMutator(shift!, 0, 0)],
  // Sorting is done on a copy and written back after all comparisons, a throwing comparator leaves the array unchanged.
  ['sort', createMutator(sort!, 0, 0)],
  ['splice', createMutator(splice!, 2, Infinity)],
  ['unshift', createMutator(unshift!, 0, Infinity)]
]);

/**
 * Creates an array of a custom property, which is an undoable array wrapped by a proxy exposed to userland.
 *
 * Every write to the exposed array calls `onWrite()` first, which should throw if the array is not writable.
 *
 * The exposed array never holds invalid values or holes, writes are validated immediately, and rejected atomically:
 *
 * - elements must be `boolean`, `number` (except `NaN`), or `string`
 * - mutating methods (e.g. `push()`, `splice()`) validate all new elements before modifying the array
 * - writing an element at index beyond `length` throws, writing at `length` appends
 * - shrinking `length` is supported, growing `length` throws, e.g. `array.length = 10` no longer pre-allocates
 * - deleting an element throws, use `splice()` instead
 *
 * Generic methods called with the exposed array as `this` (e.g. `Array.prototype.splice.call(array, 0, 1)`) are not
 * supported, they may delete elements or grow `length` in intermediate steps and throw halfway through. Call the
 * method on the exposed array instead, e.g. `array.splice(0, 1)`.
 */
function createCustomPropertyArray(
  key: string,
  values: readonly CustomPropertyValue[],
  onWrite: () => void
): CustomPropertyArray {
  const array = createUndoableArray<CustomPropertyValue>(values);
  const state: CustomPropertyArrayState = { array, key, onWrite };

  // 2 layers of traps: this proxy validates, the undoable array saves changes, then they are applied to the array.
  const exposed: CustomPropertyValue[] = new Proxy(array, {
    defineProperty(target, property, descriptor) {
      onWrite();

      if (property === 'length') {
        'value' in descriptor && assertLength(key, descriptor.value, target.length);
      } else {
        const index = toIndex(property);

        if (index !== -1) {
          if ('get' in descriptor || 'set' in descriptor) {
            throw new TypeError(`Element of "${key}" must be a data property`);
          }

          assertNoHoleAt(key, index, target.length);

          // Defining a new element without value is the same as setting it to `undefined`.
          ('value' in descriptor || index === target.length) && assertCustomPropertyElement(key, descriptor.value);
        }
      }

      // Other properties are rejected by the undoable array.
      return Reflect.defineProperty(target, property, descriptor);
    },
    deleteProperty(target, property) {
      onWrite();

      const index = toIndex(property);

      if (index !== -1 && index < target.length) {
        throw new TypeError(`Value of "${key}" must not have holes, cannot delete element at index ${index}`);
      }

      return Reflect.deleteProperty(target, property);
    },
    get(target, property, receiver) {
      if (property === STATE) {
        return receiver === exposed ? state : undefined;
      }

      return MUTATORS.get(property) ?? Reflect.get(target, property, receiver);
    },
    preventExtensions() {
      throw new TypeError('Cannot prevent extensions on a property of a node');
    },
    set(target, property, value, receiver) {
      if (receiver !== exposed) {
        // Objects inheriting from the exposed array (e.g. Object.create(exposed)) do not modify the array.
        return Reflect.set(target, property, value, receiver);
      }

      onWrite();

      if (property === 'length') {
        assertLength(key, value, target.length);
      } else {
        const index = toIndex(property);

        if (index !== -1) {
          assertNoHoleAt(key, index, target.length);
          assertCustomPropertyElement(key, value);
        }
      }

      // Other properties are rejected by the undoable array.
      return Reflect.set(target, property, value);
    },
    setPrototypeOf() {
      throw new TypeError('Cannot set prototype on a property of a node');
    }
  });

  return { array, exposed };
}

export { createCustomPropertyArray, type CustomPropertyArray, type CustomPropertyValue };
