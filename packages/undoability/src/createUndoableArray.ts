// Namespace import so operations read as `undoableArray[Symbol.checkpoint]()`.
// eslint-disable-next-line import/no-namespace
import * as Symbol from './symbol.ts';

/** Undoable version of the array, read-writeable, use `[Symbol.checkpoint]()` or `[Symbol.restore]()` to save or discard changes. */
type UndoableArray<T> = T[] & {
  readonly [Symbol.checkpoint]: () => boolean;
  readonly [Symbol.restore]: () => boolean;
};

type UndoableArrayState = {
  /** Length of the array at the last checkpoint or restore. */
  checkpointLength: number;
  /** Lowest length since the last checkpoint or restore, elements at or above it are saved when they were truncated. */
  floor: number;
  /** Existing indices in ascending order, taken on the first large truncation since the last checkpoint or restore. */
  indices: number[] | undefined;
  /** Checkpointed values of elements which were changed since the last checkpoint or restore, `ABSENT` marks a hole. */
  readonly saved: Map<number, unknown>;
  /** The dirty array, which is the proxy target, it only has elements and `length`, all elements are data properties. */
  readonly target: unknown[];
};

/** Marks an element which was a hole when checkpointed. */
const ABSENT = globalThis.Symbol('ABSENT');

/** Maximum number of truncated indices to check one by one, otherwise, existing indices are used to skip holes. */
const DENSE_TRUNCATION_LIMIT = 1024;

const MAX_ARRAY_LENGTH = 4294967295;

const { hasOwn } = Object;

/** Returns the array index of the key, or `-1` if the key is not an array index. */
function toIndex(key: string | symbol): number {
  if (typeof key !== 'string') {
    return -1;
  }

  const { length } = key;

  // Canonical array indices are 1 to 10 digits without leading zero, checking characters avoids string allocation.
  if (!length || length > 10 || (length > 1 && key.charCodeAt(0) === 48)) {
    return -1;
  }

  for (let position = 0; position < length; position++) {
    const code = key.charCodeAt(position);

    if (code < 48 || code > 57) {
      return -1;
    }
  }

  const index = +key;

  return index < MAX_ARRAY_LENGTH ? index : -1;
}

/** Returns the array index of the key, throws if the key is not an array index. */
function assertIndex(key: string | symbol): number {
  const index = toIndex(key);

  if (index === -1) {
    throw new TypeError(
      `Cannot modify property ${JSON.stringify(String(key))}, only elements and "length" can be modified.`
    );
  }

  return index;
}

/** Saves the checkpointed value of the element before it is changed, elements appended after the checkpoint are not saved. */
function save({ checkpointLength, saved, target }: UndoableArrayState, index: number): void {
  index < checkpointLength && !saved.has(index) && saved.set(index, hasOwn(target, index) ? target[index] : ABSENT);
}

/** Converts the length once, and saves elements which will be removed by setting the length of the array to it. */
function saveTruncation(state: UndoableArrayState, value: unknown): number {
  const length = +(value as number);
  const { floor, saved, target } = state;

  // Elements at or above the floor were either saved, holes, or appended after the checkpoint.
  // Invalid length is left to the array to throw `RangeError`.
  if (length >>> 0 !== length || length >= floor) {
    return length;
  }

  const saveElement = (index: number) =>
    index < floor && hasOwn(target, index) && !saved.has(index) && saved.set(index, target[index]);

  if (floor - length <= DENSE_TRUNCATION_LIMIT) {
    for (let index = length; index < floor; index++) {
      saveElement(index);
    }
  } else {
    // Sparse arrays could have a large length with few elements, use existing indices to skip holes. The indices are
    // enumerated once per checkpoint, and each truncation only consumes the truncated range, so repeated truncations
    // do not rescan the surviving elements. Indices filled after enumeration are saved by the traps.
    const indices = (state.indices ||= Object.keys(target).map(Number));

    while (indices.length && (indices[indices.length - 1] as number) >= length) {
      saveElement(indices.pop() as number);
    }
  }

  state.floor = length;

  return length;
}

/** Copies elements of an array, holes are kept, `Symbol.isConcatSpreadable` and non-index properties are ignored. */
function copyArray(array: readonly unknown[]): unknown[] {
  if (typeof (array as unknown as Record<symbol, unknown>)[globalThis.Symbol.isConcatSpreadable] === 'undefined') {
    // Fast path: `concat()` keeps holes, unlike spread and `Array.from()`.
    return Array.prototype.concat.call([], array);
  }

  const copy: unknown[] = [];

  // Non-enumerable elements are copied too, same as `concat()`.
  for (const key of Object.getOwnPropertyNames(array)) {
    const index = toIndex(key);

    index === -1 || (copy[index] = array[index]);
  }

  copy.length = array.length;

  return copy;
}

function isDirty({ checkpointLength, saved, target }: UndoableArrayState): boolean {
  return !!saved.size || target.length !== checkpointLength;
}

function reset(state: UndoableArrayState): void {
  state.saved.clear();
  state.checkpointLength = state.floor = state.target.length;
  state.indices = undefined;
}

/** Returns `true` if there were changes to discard, otherwise, `false`. */
function restoreUndoableArray(state: UndoableArrayState): boolean {
  if (!isDirty(state)) {
    return false;
  }

  const { checkpointLength, saved, target } = state;

  // Removes appended elements, or re-grows truncated array with holes, truncated elements were saved.
  target.length = checkpointLength;

  for (const [index, value] of saved) {
    // Defines instead of assigns, so inherited setters (if any) are not involved.
    value === ABSENT
      ? delete target[index]
      : Object.defineProperty(target, index, { configurable: true, enumerable: true, value, writable: true });
  }

  reset(state);

  return true;
}

/** Returns `true` if there were changes to save, otherwise, `false`. */
function checkpointUndoableArray(state: UndoableArrayState): boolean {
  if (!isDirty(state)) {
    return false;
  }

  reset(state);

  return true;
}

/**
 * Creates an undoable array, elements of `initial` will become the checkpointed values, holes are kept for arrays.
 *
 * - The undoable array is a genuine array (`Array.isArray()` returns `true`), all reads and iterations (e.g. index access,
 *   `length`, `for...of`, `map()`, `Object.keys()`) work on the dirty array in the same order, holes are kept.
 * - Changes made via any means (e.g. index assignment, `length`, `push()`, `splice()`, `sort()`, `delete`) are dirty until
 *   `[Symbol.checkpoint]()` or `[Symbol.restore]()` is called.
 * - Only the original values of changed elements are saved, the cost of checkpoint and restore is proportional to the
 *   number of changes, elements appended after the last checkpoint are not saved.
 * - Only elements and `length` can be modified, setting or defining other properties (e.g. `array.value`,
 *   `array[Symbol.iterator]`) throws `TypeError`. Non-index properties of `initial` are not copied.
 * - Elements must be configurable, enumerable, and writable data properties, `length` cannot be made non-writable,
 *   the array cannot be made non-extensible (e.g. `Object.freeze()`), and the prototype cannot be changed.
 * - Operations are exposed as `[Symbol.checkpoint]` and `[Symbol.restore]` on a per-array frozen prototype which inherits
 *   from `Array.prototype`, they are not own properties of the array.
 * - State is kept in closures of each array, not in a module-level store, so multiple copies of this package can work
 *   on arrays created by each other.
 */
function createUndoableArray<T>(initial?: Iterable<T> | ArrayLike<T> | null | undefined): UndoableArray<T> {
  const target = Array.isArray(initial) ? copyArray(initial) : Array.from(initial || []);

  const state: UndoableArrayState = {
    checkpointLength: target.length,
    floor: target.length,
    indices: undefined,
    saved: new Map(),
    target
  };

  // Only writes are trapped, reads are forwarded to the dirty array as-is.
  const undoableArray: unknown[] = new Proxy(target, {
    defineProperty(_, key, descriptor) {
      if (key === 'length') {
        if (descriptor.writable === false) {
          throw new TypeError('Cannot make length of an undoable array non-writable.');
        }

        return 'value' in descriptor
          ? Reflect.defineProperty(target, key, { ...descriptor, value: saveTruncation(state, descriptor.value) })
          : Reflect.defineProperty(target, key, descriptor);
      }

      const index = assertIndex(key);

      if ('get' in descriptor || 'set' in descriptor) {
        throw new TypeError('Accessor property is not supported, only data property can be defined.');
      } else if ((['configurable', 'enumerable', 'writable'] as const).some(name => descriptor[name] === false)) {
        throw new TypeError('Element must be configurable, enumerable, and writable.');
      }

      save(state, index);

      // Unspecified attributes default to `true`, so all elements remain restorable.
      return Reflect.defineProperty(target, key, {
        configurable: true,
        enumerable: true,
        writable: true,
        ...descriptor
      });
    },
    deleteProperty(_, key) {
      const index = toIndex(key);

      // Non-index properties other than `length` never exist, deleting them is no-op.
      index === -1 || save(state, index);

      return Reflect.deleteProperty(target, key);
    },
    preventExtensions() {
      throw new TypeError('Cannot prevent extensions on an undoable array.');
    },
    set(_, key, value, receiver) {
      if (receiver !== undoableArray) {
        // Objects inheriting from the undoable array (e.g. Object.create(undoableArray)) do not modify the array.
        return Reflect.set(target, key, value, receiver);
      }

      if (key === 'length') {
        return Reflect.set(target, key, saveTruncation(state, value));
      }

      save(state, assertIndex(key));

      // Fast path: own elements are data properties and inherited setters are not involved. Otherwise, forward the
      // receiver, so writes made by inherited setters (if any) go through the traps.
      return hasOwn(target, key) || !(key in target)
        ? Reflect.set(target, key, value)
        : Reflect.set(target, key, value, receiver);
    },
    setPrototypeOf() {
      throw new TypeError('Cannot set prototype on an undoable array.');
    }
  });

  function assertReceiver(receiver: unknown): void {
    if (receiver !== undoableArray) {
      throw new TypeError('Method called on incompatible receiver.');
    }
  }

  // Same as `Array.prototype`, methods are not enumerable.
  const descriptors: PropertyDescriptorMap = {
    [Symbol.checkpoint]: {
      value: function checkpoint(this: unknown): boolean {
        assertReceiver(this);

        return checkpointUndoableArray(state);
      }
    },
    [Symbol.restore]: {
      value: function restore(this: unknown): boolean {
        assertReceiver(this);

        return restoreUndoableArray(state);
      }
    }
  };

  // Operations are placed on a per-array frozen prototype, so the array itself has no extra own properties.
  Object.setPrototypeOf(target, Object.freeze(Object.create(Array.prototype, descriptors)));

  return undoableArray as UndoableArray<T>;
}

export { createUndoableArray, type UndoableArray };
