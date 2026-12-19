import { checkpoint, hasChanges, isLocked, lock, restore, unlock } from './symbol.ts';

type ArrayState = {
  /** Elements or `length` were changed since the last checkpoint or restore, even if the changes were reverted manually. */
  changed: boolean;
  /** Length of the array at the last checkpoint or restore. */
  checkpointLength: number;
  /** Lowest length since the last checkpoint or restore, elements at or above it are saved when they were truncated. */
  floor: number;
  /** Existing indices in ascending order, taken when a truncation finds too many holes since the last checkpoint or restore. */
  indices: number[] | undefined;
  /** Modifications, checkpoint, and restore are disallowed. */
  locked: boolean;
  /** Checkpointed values of elements which were changed since the last checkpoint or restore, `ABSENT` marks a hole. */
  readonly saved: Map<number, unknown>;
  /** The genuine array which is the proxy target, it only has elements and `length`, all elements are data properties. */
  readonly target: unknown[];
};

/** Marks an element which was a hole when checkpointed. */
const ABSENT = Symbol('ABSENT');

/** Maximum number of holes to check one by one on truncation, beyond that, existing indices are used to skip holes. */
const TRUNCATION_HOLE_LIMIT = 1024;

const MAX_ARRAY_LENGTH = 4294967295;

/** Brands `LastKnownGoodArray` of all copies of this package via the global registry. */
const arrayBrand: unique symbol = Symbol.for('@compulim/lastknowngood/Array');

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

/** Throws if the array is locked, must be called before any modifications. */
function assertUnlocked({ locked }: ArrayState): void {
  if (locked) {
    throw new TypeError('Cannot modify a locked object, call unlock() first.');
  }
}

/** Saves the checkpointed value of the element before it is changed, elements appended after the checkpoint are not saved. */
function save(state: ArrayState, index: number): void {
  const { checkpointLength, saved, target } = state;

  state.changed = true;
  index < checkpointLength && !saved.has(index) && saved.set(index, hasOwn(target, index) ? target[index] : ABSENT);
}

/** Converts the length once, and saves elements which will be removed by setting the length of the array to it. */
function saveTruncation(state: ArrayState, value: unknown): number {
  const length = +(value as number);

  // Coercion could run user code (e.g. `valueOf()` calling `lock()`), recheck before saving or modifying anything.
  assertUnlocked(state);

  const { floor, saved, target } = state;

  length >>> 0 === length && length !== target.length && (state.changed = true);

  // Elements at or above the floor were either saved, holes, or appended after the checkpoint.
  // Invalid length is left to the array to throw `RangeError`.
  if (length >>> 0 !== length || length >= floor) {
    return length;
  }

  const saveElement = (index: number) =>
    index < floor && hasOwn(target, index) && !saved.has(index) && saved.set(index, target[index]);

  // Checking an index is much cheaper than enumerating all indices, scans the truncated range from the top until too
  // many holes are found. Dense arrays are O(truncated), the scan is skipped if indices were already enumerated.
  let index = floor;

  for (let holes = 0; !state.indices && index > length && holes <= TRUNCATION_HOLE_LIMIT;) {
    hasOwn(target, --index) ? saveElement(index) : holes++;
  }

  if (index > length) {
    // Sparse arrays could have a large length with few elements, use existing indices to skip holes. The indices are
    // enumerated once per checkpoint, and each truncation only consumes the truncated range, so repeated truncations
    // do not rescan the surviving elements. Indices filled after enumeration are saved by the traps. Elements already
    // saved by the scan above are skipped.
    const indices = (state.indices ||= Object.keys(target).map(Number));

    while (indices.length && (indices[indices.length - 1] as number) >= length) {
      saveElement(indices.pop() as number);
    }
  }

  state.floor = length;

  return length;
}

function isDirty({ changed }: ArrayState): boolean {
  return changed;
}

function reset(state: ArrayState): void {
  state.changed = false;
  state.saved.size && state.saved.clear();
  state.checkpointLength = state.floor = state.target.length;
  state.indices = undefined;
}

/** Saves all changes, O(changes). */
function checkpointArray(state: ArrayState): void {
  assertUnlocked(state);
  isDirty(state) && reset(state);
}

/** Discards all changes, O(changes). */
function restoreArray(state: ArrayState): void {
  assertUnlocked(state);

  if (!isDirty(state)) {
    return;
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
}

/** Disallows modifications, checkpoint, and restore. Throws if there are changes since the last checkpoint or restore. */
function lockArray(state: ArrayState): void {
  if (isDirty(state)) {
    throw new TypeError('Cannot lock an object with unchecked changes, call checkpoint() or restore() first.');
  }

  state.locked = true;
}

/** Creates the proxy of the genuine array, only writes are trapped, reads are forwarded to the array as-is. */
function createProxy(state: ArrayState): unknown[] {
  const { target } = state;

  const proxy: unknown[] = new Proxy(target, {
    defineProperty(_, key, descriptor) {
      assertUnlocked(state);

      if (key === 'length') {
        if (descriptor.writable === false) {
          throw new TypeError('Cannot make length of the array non-writable.');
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
      assertUnlocked(state);

      const index = toIndex(key);

      // Non-index properties other than `length` never exist, deleting them is no-op.
      index === -1 || save(state, index);

      return Reflect.deleteProperty(target, key);
    },
    preventExtensions() {
      throw new TypeError('Cannot prevent extensions on the array.');
    },
    set(_, key, value, receiver) {
      if (receiver !== proxy) {
        // Objects inheriting from the array (e.g. Object.create(array)) do not modify the array.
        return Reflect.set(target, key, value, receiver);
      }

      assertUnlocked(state);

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
      throw new TypeError('Cannot set prototype on the array.');
    }
  });

  return proxy;
}

/** Creates the genuine array and returns its proxy, so the derived class can keep the state in a private field. */
class ProxiedArray<T> extends globalThis.Array<T> {
  constructor(box: [ArrayState?], items: T[]) {
    super(...items);

    const state: ArrayState = {
      changed: false,
      checkpointLength: this.length,
      floor: this.length,
      indices: undefined,
      locked: false,
      saved: new Map(),
      target: this
    };

    box[0] = state;

    // The derived class will install its private fields on the proxy.
    // eslint-disable-next-line no-constructor-return
    return createProxy(state) as ProxiedArray<T>;
  }
}

/**
 * Array with checkpoint and restore, the constructor has the same signature as `Array`. Elements passed to the
 * constructor, `Array.from()`, or `Array.of()` become the checkpointed elements.
 *
 * - It is a genuine array (`Array.isArray()` returns `true`), all reads and iterations (e.g. index access, `length`,
 *   `for...of`, `map()`, `Object.keys()`) work on the current elements in the same order, holes are kept.
 * - Changes made via any means (e.g. index assignment, `length`, `push()`, `unshift()`, `splice()`, `sort()`, `delete`)
 *   are tracked until `checkpoint()` or `restore()` is called.
 * - Only the checkpointed values of changed elements are saved, `checkpoint()` and `restore()` are O(changes).
 * - Only elements and `length` can be modified, setting or defining other properties (e.g. `array.value`) throws
 *   `TypeError`.
 * - Elements must be configurable, enumerable, and writable data properties, `length` cannot be made non-writable,
 *   the array cannot be made non-extensible (e.g. `Object.freeze()`), and the prototype cannot be changed.
 * - Methods which create new arrays (e.g. `map()`, `filter()`, `slice()`, `concat()`) return native arrays.
 * - It cannot be subclassed, constructing a subclass throws `TypeError`.
 */
class LastKnownGoodArray<T> extends ProxiedArray<T> {
  constructor(arrayLength?: number);
  constructor(...items: T[]);
  constructor(...items: T[]) {
    // Subclass could run code before the instance is fully initialized (e.g. class fields, `lock()` in constructor).
    if (new.target !== LastKnownGoodArray) {
      throw new TypeError('LastKnownGoodArray cannot be subclassed.');
    }

    const box: [ArrayState?] = [];

    super(box, items);

    this.#state = box[0] as ArrayState;
  }

  #state: ArrayState;

  static readonly [arrayBrand] = true;

  /** Methods which create new arrays return native arrays, which are cheaper. */
  static override get [Symbol.species](): ArrayConstructor {
    return globalThis.Array;
  }

  static override from<T>(iterable: Iterable<T> | ArrayLike<T>): LastKnownGoodArray<T>;
  static override from<T, U>(
    iterable: Iterable<T> | ArrayLike<T>,
    mapfn: (value: T, index: number) => U,
    thisArg?: unknown
  ): LastKnownGoodArray<U>;
  static override from<T, U>(
    iterable: Iterable<T> | ArrayLike<T>,
    mapfn?: ((value: T, index: number) => U) | undefined,
    thisArg?: unknown
  ): LastKnownGoodArray<T | U> {
    if (this !== LastKnownGoodArray) {
      return LastKnownGoodArray.#isOtherCopy(this)
        ? // Same class from another copy of this package, let it create its own instance.
          (Reflect.apply(this.from, this, [iterable, mapfn, thisArg]) as LastKnownGoodArray<T | U>)
        : // Called on another constructor (e.g. via `from.call()`), let `Array.from()` do the work.
          (Reflect.apply(globalThis.Array.from, this, [iterable, mapfn, thisArg]) as LastKnownGoodArray<T | U>);
    }

    // Same order as `Array.from()`: validates the mapper, reads `Symbol.iterator` once, constructs, then consumes the
    // source. Only `undefined` means no mapper.
    if (mapfn !== undefined && typeof mapfn !== 'function') {
      throw new TypeError('The mapper of from() must be a function.');
    }

    // Reads the property instead of `in`, so primitives (e.g. strings) work and `undefined` or `null` means not iterable.
    const iteratorMethod = (iterable as Partial<Iterable<T>>)[Symbol.iterator];

    if (iteratorMethod != null) {
      if (typeof iteratorMethod !== 'function') {
        throw new TypeError('Symbol.iterator of the source must be a function.');
      }

      // Iterables construct with no arguments.
      return LastKnownGoodArray.#fromItems<T | U>([], write => {
        const iterator = Reflect.apply(iteratorMethod, iterable, []) as Iterator<T>;
        const next = iterator.next;

        for (let index = 0; ; index++) {
          const result = Reflect.apply(next, iterator, []) as IteratorResult<T>;

          if (Object(result) !== result) {
            throw new TypeError('Iterator result must be an object.');
          }

          if (result.done) {
            return index;
          }

          // Same as `Array.from()`: the iterator is not closed if reading the value throws.
          const { value } = result;

          try {
            // Same as `Array.from()`: writes each element before mapping the next.
            write(index, mapfn ? Reflect.apply(mapfn, thisArg, [value, index]) : value);
          } catch (error) {
            // Same as `Array.from()`: closes the iterator on abrupt completion, the original error wins.
            try {
              iterator.return?.();
            } catch {
              // Intentionally ignored.
            }

            throw error;
          }
        }
      });
    }

    // Array-likes construct with the length, elements are read after construction.
    const arrayLike = Object(iterable) as ArrayLike<T>;
    const length = Math.min(Math.max(Math.trunc(+arrayLike.length) || 0, 0), Number.MAX_SAFE_INTEGER);

    return LastKnownGoodArray.#fromItems<T | U>([length], write => {
      for (let index = 0; index < length; index++) {
        const value = arrayLike[index] as T;

        write(index, mapfn ? Reflect.apply(mapfn, thisArg, [value, index]) : value);
      }

      return length;
    });
  }

  static override of<T>(...items: T[]): LastKnownGoodArray<T> {
    if (this !== LastKnownGoodArray) {
      return LastKnownGoodArray.#isOtherCopy(this)
        ? // Same class from another copy of this package, let it create its own instance.
          (Reflect.apply(this.of, this, items) as LastKnownGoodArray<T>)
        : // Called on another constructor (e.g. via `of.call()`), let `Array.of()` do the work.
          (Reflect.apply(globalThis.Array.of, this, items) as LastKnownGoodArray<T>);
    }

    // Same as `Array.of()`: constructs with the number of items.
    return LastKnownGoodArray.#fromItems([items.length], write => {
      items.forEach((item, index) => write(index, item));

      return items.length;
    });
  }

  /** Returns `true` if the value is `LastKnownGoodArray` of another copy of this package, i.e. it has its own factories. */
  static #isOtherCopy(value: unknown): value is typeof LastKnownGoodArray {
    return (
      typeof value === 'function' &&
      hasOwn(value, arrayBrand) &&
      // Guards against infinite recursion, e.g. sharing factories with this copy.
      (value as typeof LastKnownGoodArray).from !== LastKnownGoodArray.from &&
      (value as typeof LastKnownGoodArray).of !== LastKnownGoodArray.of
    );
  }

  /**
   * Creates an instance, then `fill()` writes each element and returns the length. Elements are written immediately
   * (same as `Array.from()` and `Array.of()`). Fast path: fills the underlying array directly without going through the
   * traps, then checkpoints. No user code can reach the instance before it is returned, as subclassing is denied.
   */
  static #fromItems<T>(
    constructorArgs: [number?],
    fill: (write: (index: number, value: T) => void) => number
  ): LastKnownGoodArray<T> {
    const array = new LastKnownGoodArray<T>(...(constructorArgs as [number]));
    const state = array.#state;
    const { target } = state;

    const prototype = Object.getPrototypeOf(target);

    // Same as `Array.from()` and `Array.of()`, setters on the prototype chain (e.g. index 0) must not be invoked, they
    // would see the target. Detaching the prototype makes assignment safe, it is much cheaper than defining.
    Object.setPrototypeOf(target, null);

    try {
      target.length = fill((index, value) => {
        target[index] = value;
      });
    } finally {
      Object.setPrototypeOf(target, prototype);
    }

    // Elements were written directly, the traps did not mark them as changes.
    reset(state);

    return array;
  }

  // Mutating methods throw when locked, even if they would not write anything (e.g. `sort()` of 1 element).
  override copyWithin(...args: Parameters<T[]['copyWithin']>): this {
    assertUnlocked(this.#state);

    return super.copyWithin(...args);
  }

  override fill(...args: Parameters<T[]['fill']>): this {
    assertUnlocked(this.#state);

    return super.fill(...args);
  }

  override pop(): T | undefined {
    assertUnlocked(this.#state);

    return super.pop();
  }

  override push(...items: T[]): number {
    assertUnlocked(this.#state);

    return super.push(...items);
  }

  override reverse(): T[] {
    assertUnlocked(this.#state);

    return super.reverse();
  }

  override shift(): T | undefined {
    assertUnlocked(this.#state);

    return super.shift();
  }

  override sort(...args: Parameters<T[]['sort']>): this {
    assertUnlocked(this.#state);

    return super.sort(...args);
  }

  override splice(...args: [start: number, deleteCount?: number, ...items: T[]]): T[] {
    assertUnlocked(this.#state);

    // Forwards the exact arguments, `splice(0)` and `splice(0, undefined)` are different.
    return Reflect.apply(super.splice, this, args) as T[];
  }

  override unshift(...items: T[]): number {
    assertUnlocked(this.#state);

    return super.unshift(...items);
  }

  [checkpoint](): void {
    checkpointArray(this.#state);
  }

  [hasChanges](): boolean {
    return isDirty(this.#state);
  }

  [isLocked](): boolean {
    return this.#state.locked;
  }

  [lock](): void {
    lockArray(this.#state);
  }

  [restore](): void {
    restoreArray(this.#state);
  }

  [unlock](): void {
    this.#state.locked = false;
  }
}

export { LastKnownGoodArray };
