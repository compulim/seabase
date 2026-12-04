// Namespace import so operations read as `undoableArray[Symbol.checkpoint]()`.
// eslint-disable-next-line import/no-namespace
import * as Symbol from './symbol.ts';

/** Undoable version of the array, read-writeable, use `[Symbol.checkpoint]()` or `[Symbol.restore]()` to save or discard changes. */
type UndoableArray<T> = T[] & {
  readonly [Symbol.checkpoint]: () => boolean;
  readonly [Symbol.restore]: () => boolean;
};

/** Array index (as number), or non-index property key. */
type Key = number | string | symbol;

type UndoableArrayState = {
  /** Length of the array at the last checkpoint or restore. */
  checkpointLength: number;
  /** Lowest length since the last checkpoint or restore, elements at or above it are saved when they were truncated. */
  floor: number;
  /** Existing indices below `floor` in ascending order, taken on the first large truncation since the last checkpoint or restore. */
  indices: number[] | undefined;
  /** Checkpointed values of keys which were changed since the last checkpoint or restore, `ABSENT` marks a hole or a new property. */
  readonly saved: Map<Key, unknown>;
  /** Checkpointed non-index keys in order, only taken when a checkpointed non-index property is deleted. */
  snapshot: readonly (string | symbol)[] | undefined;
  /** The dirty array, which is the proxy target, it has no accessor properties and all properties except `length` are configurable. */
  readonly target: Record<Key, unknown> & unknown[];
};

/** Marks a property which did not exist when checkpointed. */
const ABSENT = globalThis.Symbol('ABSENT');

/** Maximum number of truncated indices to check one by one, otherwise, existing indices are used to skip holes. */
const DENSE_TRUNCATION_LIMIT = 1024;

const MAX_ARRAY_LENGTH = 4294967295;

/** Name which could lead to prototype pollution when the array is copied by userland (e.g. `Object.assign()`). */
const PROTO_KEY = '__proto__';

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

function assertKey(key: string | symbol): void {
  if (key === PROTO_KEY || key === Symbol.checkpoint || key === Symbol.restore) {
    throw new TypeError(`Cannot modify property ${JSON.stringify(String(key))}.`);
  }
}

/** Saves the checkpointed value of the key before it is changed, does nothing if it was already saved. */
function save({ saved, target }: UndoableArrayState, key: Key): void {
  saved.has(key) || saved.set(key, hasOwn(target, key) ? target[key] : ABSENT);
}

/** Saves the checkpointed value of the property before it is changed, elements appended after the checkpoint are not saved. */
function saveProperty(state: UndoableArrayState, key: string | symbol): void {
  const index = toIndex(key);

  if (index === -1) {
    save(state, key);
  } else if (index < state.checkpointLength) {
    save(state, index);
  }
}

/** Saves elements which will be removed by setting the length of the array to `length`. */
function saveTruncation(state: UndoableArrayState, length: number): void {
  const { floor, saved, target } = state;

  if (length >= floor) {
    // Elements at or above the floor were either saved, holes, or appended after the checkpoint.
    return;
  }

  if (floor - length <= DENSE_TRUNCATION_LIMIT) {
    for (let index = length; index < floor; index++) {
      hasOwn(target, index) && !saved.has(index) && saved.set(index, target[index]);
    }
  } else {
    // Sparse arrays could have a large length with few elements, use existing indices to skip holes. The indices are
    // enumerated once per checkpoint, and each truncation only consumes the truncated range, so repeated truncations
    // do not rescan the surviving elements.
    // Indices filled after enumeration are either saved by the traps or appended after the checkpoint.
    const indices = (state.indices ||= Object.keys(target)
      .map(toIndex)
      .filter(index => index !== -1 && index < floor));

    for (let index = indices.pop(); typeof index !== 'undefined'; index = indices.pop()) {
      if (index < length) {
        indices.push(index);
        break;
      }

      index < floor && hasOwn(target, index) && !saved.has(index) && saved.set(index, target[index]);
    }
  }

  state.floor = length;
}

/** Takes a snapshot of checkpointed non-index keys in order, so the order can be restored after deletion and re-adding. */
function takeSnapshot(state: UndoableArrayState): void {
  const { saved, target } = state;

  // No checkpointed non-index properties were deleted yet, all of them are still own properties in their original order.
  state.snapshot = Reflect.ownKeys(target).filter(
    key => key !== 'length' && toIndex(key) === -1 && saved.get(key) !== ABSENT
  );
}

function defineDataProperty(target: object, key: Key, value: unknown): void {
  Object.defineProperty(target, key, { configurable: true, enumerable: true, value, writable: true });
}

/** Copies elements of an array, holes are kept, `Symbol.isConcatSpreadable` of the array is ignored. */
function copyArray(array: readonly unknown[]): unknown[] {
  if (typeof (array as unknown as Record<symbol, unknown>)[globalThis.Symbol.isConcatSpreadable] === 'undefined') {
    // Fast path: `concat()` keeps holes, unlike spread and `Array.from()`.
    return Array.prototype.concat.call([], array);
  }

  const copy: unknown[] = [];

  for (const key of Object.keys(array)) {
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
  state.snapshot = undefined;
}

/** Returns `true` if there were changes to discard, otherwise, `false`. */
function restoreUndoableArray(state: UndoableArrayState): boolean {
  if (!isDirty(state)) {
    return false;
  }

  const { checkpointLength, saved, snapshot, target } = state;

  // Removes appended elements, or re-grows truncated array with holes, truncated elements were saved.
  target.length = checkpointLength;

  for (const [key, value] of saved) {
    // Defines instead of assigns, so inherited setters or read-only properties (e.g. `Symbol.unscopables`) are not involved.
    value === ABSENT ? delete target[key] : defineDataProperty(target, key, value);
  }

  if (snapshot) {
    // Re-adding deleted non-index properties would change their order, re-add all of them in the checkpointed order.
    const values = snapshot.map(key => target[key]);

    for (const key of snapshot) {
      delete target[key];
    }

    snapshot.forEach((key, index) => defineDataProperty(target, key, values[index]));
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
 * - Properties must be configurable, enumerable, and writable data properties, `length` cannot be made non-writable,
 *   the array cannot be made non-extensible (e.g. `Object.freeze()`), and the prototype cannot be changed.
 * - Operations are exposed as `[Symbol.checkpoint]` and `[Symbol.restore]` on a per-array frozen prototype which inherits
 *   from `Array.prototype`, they are not own properties of the array.
 * - State is kept in closures of each array, not in a module-level store, so multiple copies of this package can work
 *   on arrays created by each other.
 */
function createUndoableArray<T>(initial?: Iterable<T> | ArrayLike<T> | null | undefined): UndoableArray<T> {
  const target = (
    Array.isArray(initial) ? copyArray(initial) : Array.from(initial || [])
  ) as UndoableArrayState['target'];

  const state: UndoableArrayState = {
    checkpointLength: target.length,
    floor: target.length,
    indices: undefined,
    saved: new Map(),
    snapshot: undefined,
    target
  };

  // Only writes are trapped, reads are forwarded to the dirty array as-is.
  const undoableArray: unknown[] = new Proxy(target, {
    defineProperty(_, key, descriptor) {
      if (key === 'length') {
        if (descriptor.writable === false) {
          throw new TypeError('Cannot make length of an undoable array non-writable.');
        }

        if (!('value' in descriptor)) {
          return Reflect.defineProperty(target, key, descriptor);
        }

        // Converts once, so the value saved for truncation is the same as the value applied to the array.
        const length = +descriptor.value;

        length >>> 0 === length && saveTruncation(state, length);

        // Invalid length will throw `RangeError`.
        return Reflect.defineProperty(target, key, { ...descriptor, value: length });
      }

      assertKey(key);

      if ('get' in descriptor || 'set' in descriptor) {
        throw new TypeError('Accessor property is not supported, only data property can be defined.');
      } else if ((['configurable', 'enumerable', 'writable'] as const).some(name => descriptor[name] === false)) {
        throw new TypeError('Property must be configurable, enumerable, and writable.');
      }

      saveProperty(state, key);

      // Unspecified attributes default to `true`, so all properties remain restorable.
      return Reflect.defineProperty(target, key, {
        configurable: true,
        enumerable: true,
        writable: true,
        ...descriptor
      });
    },
    deleteProperty(_, key) {
      if (key !== 'length' && hasOwn(target, key)) {
        if (!state.snapshot && toIndex(key) === -1 && state.saved.get(key) !== ABSENT) {
          takeSnapshot(state);
        }

        saveProperty(state, key);
      }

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
        // Converts once, so the value saved for truncation is the same as the value applied to the array.
        const length = +value;

        length >>> 0 === length && saveTruncation(state, length);

        // Invalid length will throw `RangeError`.
        return Reflect.set(target, key, length);
      }

      assertKey(key);
      saveProperty(state, key);

      // Fast path: own properties are data properties and inherited setters are not involved. Otherwise, forward the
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

  const methods = {
    [Symbol.checkpoint](this: unknown): boolean {
      assertReceiver(this);

      return checkpointUndoableArray(state);
    },
    [Symbol.restore](this: unknown): boolean {
      assertReceiver(this);

      return restoreUndoableArray(state);
    }
  };

  const descriptors: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(methods);

  for (const key of Reflect.ownKeys(descriptors)) {
    // Same as `Array.prototype`, methods are not enumerable.
    (descriptors[key] as PropertyDescriptor).enumerable = false;
  }

  // Operations are placed on a per-array frozen prototype, so the array itself has no extra own properties.
  Object.setPrototypeOf(target, Object.freeze(Object.create(Array.prototype, descriptors)));

  return undoableArray as UndoableArray<T>;
}

export { createUndoableArray, type UndoableArray };
