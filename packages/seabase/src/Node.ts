import {
  createUndoableArray,
  createUndoableMap,
  Symbol as UndoableSymbol,
  type UndoableArray
} from '@compulim/undoability';
import { parse } from 'valibot';
import {
  addIdentifier,
  checkpoint as checkpointNodeIdentifierSet,
  create as createNodeIdentifierSet,
  deleteIdentifier,
  recordChanges,
  restore as restoreNodeIdentifierSet,
  type NodeIdentifierSet,
  type NodeIdentifierSetChanges
} from './NodeIdentifierSet.ts';
import { EMPTY_SET } from './noOp.ts';
import {
  checkpoint as checkpointLockableSet,
  create as createLockableSet,
  restore as restoreLockableSet,
  type LockableSet
} from './private/LockableSet.ts';
import { nodeIdentifierSchema, type NodeIdentifier } from './schema/NodeIdentifier.ts';

type CustomPropertyValue = boolean | number | string;

type CustomProperty = {
  /** Values of the property, checkpointable. */
  readonly values: UndoableArray<CustomPropertyValue>;
  /** Values exposed to userland, obeys the lock and validates values before forwarding to `values`. */
  readonly exposed: CustomPropertyValue[];
};

type PartKey = 'hasPart' | 'isPartOf';

type PartSlot = {
  set: NodeIdentifierSet | undefined;
  /** Stops recording changes made by userland, only set while the node is unlocked. */
  stopRecording: (() => NodeIdentifierSetChanges) | undefined;
};

/** Net changes of "hasPart" and "isPartOf" made while the node was unlocked. */
type NodeChanges = {
  readonly hasPart: NodeIdentifierSetChanges;
  readonly isPartOf: NodeIdentifierSetChanges;
};

type NodeInternals = {
  /** Adds an identifier to "hasPart" or "isPartOf" without permission check, returns `true` if it was added. */
  addPart(node: Node, key: PartKey, partId: NodeIdentifier): boolean;
  /** Throws if constraints across properties are not met, e.g. "@type" must not be empty. */
  assertValid(node: Node): void;
  /** Deletes an identifier from "hasPart" or "isPartOf" without permission check, returns `true` if it was deleted. */
  deletePart(node: Node, key: PartKey, partId: NodeIdentifier): boolean;
  getCustomProperty(node: Node, key: string): CustomPropertyValue[] | undefined;
  hasOwnKey(node: Node, key: string | symbol): boolean;
  /** Locks the node so it cannot be modified, returns changes of "hasPart" and "isPartOf" made since unlocked. */
  lock(node: Node): NodeChanges;
  ownKeys(node: Node): string[];
  setCustomProperty(node: Node, key: string, value: unknown): void;
  /** Unlocks the node so it can be modified, e.g. by the updater. */
  unlock(node: Node): void;
};

// Friend functions which can access private fields, populated by the static block of `Node`.
const internals = {} as NodeInternals;

const NO_CHANGES: NodeIdentifierSetChanges = Object.freeze({ added: EMPTY_SET, removed: EMPTY_SET });

const PART_KEYS = Object.freeze(['hasPart', 'isPartOf'] as const);

/** Standard properties which can be absent, in the order of enumeration. */
const OPTIONAL_STANDARD_KEYS: ReadonlySet<string | symbol> = Object.freeze(
  new Set(['identifier', 'hasPart', 'isPartOf', 'temporal'])
);

const STANDARD_KEYS: ReadonlySet<string | symbol> = Object.freeze(new Set(['@id', '@type', ...OPTIONAL_STANDARD_KEYS]));

/** Standard properties with a setter. */
const SETTABLE_STANDARD_KEYS: ReadonlySet<string | symbol> = Object.freeze(
  new Set(['@type', ...OPTIONAL_STANDARD_KEYS])
);

/** `Date` which cannot be modified via its setters, e.g. `setTime()`. */
class FrozenDate extends Date {}

for (const name of Object.getOwnPropertyNames(Date.prototype)) {
  name.startsWith('set') &&
    Object.defineProperty(FrozenDate.prototype, name, {
      value: function () {
        throw new TypeError('Date is frozen and cannot be modified');
      }
    });
}

Object.freeze(FrozenDate.prototype);

function assertCustomPropertyValue(value: unknown): asserts value is CustomPropertyValue {
  if (typeof value !== 'boolean' && typeof value !== 'string' && (typeof value !== 'number' || Number.isNaN(value))) {
    throw new TypeError('Value of custom property must be a boolean, number, or string');
  }
}

function assertIterable(value: unknown, name: string): asserts value is Iterable<unknown> {
  if (
    typeof value !== 'object' ||
    value === null ||
    typeof (value as Partial<Iterable<unknown>>)[Symbol.iterator] !== 'function'
  ) {
    throw new TypeError(`"${name}" must be iterable`);
  }
}

/** Custom properties are any string keys other than standard properties and members of `Node`. */
function isCustomKey(key: string | symbol): key is string {
  return typeof key === 'string' && key !== '@context' && !(key in Node.prototype);
}

/**
 * Bulk replaces values of the set by diffing in-place, values are validated by `set.add()`.
 *
 * - Only modifies values which are changed, so unchanged values are not re-added, e.g. userland returning a spread
 * - If `value` is a `Set` (most common, e.g. parsed by valibot), it is used as-is without copying
 * - Otherwise, `value` is copied into a `Set` for lookup, it could be a lazy iterator over the set itself
 * - Order of existing values are kept, new values are appended
 */
function replaceSetValues<T>(set: Set<T>, value: unknown, name: string): void {
  if (value === set) {
    return;
  } else if (typeof value === 'undefined') {
    set.clear();

    return;
  }

  let nextValues: ReadonlySet<unknown>;

  if (value instanceof Set) {
    nextValues = value;
  } else {
    assertIterable(value, name);
    nextValues = new Set(value);
  }

  // Deleting the current value while iterating a `Set` is safe.
  for (const current of set) {
    nextValues.has(current) || set.delete(current);
  }

  for (const next of nextValues) {
    set.has(next as T) || set.add(next as T);
  }
}

function stopRecording(slot: PartSlot): NodeIdentifierSetChanges {
  const { stopRecording } = slot;

  slot.stopRecording = undefined;

  return stopRecording?.() ?? NO_CHANGES;
}

function validateType(value: unknown): string {
  if (typeof value !== 'string' || !value) {
    throw new TypeError('Value of "@type" must be a non-empty string');
  }

  return value;
}

/**
 * Traps operations on the node, so custom properties can be accessed as if they were normal properties.
 *
 * Each node has its own handler instance, traps are shared via the prototype.
 */
class NodeProxyHandler implements ProxyHandler<object> {
  node!: Node;

  defineProperty(): never {
    throw new TypeError('Cannot define property on a node, set the property instead');
  }

  deleteProperty(target: object, key: string | symbol): boolean {
    if (isCustomKey(key)) {
      internals.setCustomProperty(this.node, key, undefined);
    } else if (OPTIONAL_STANDARD_KEYS.has(key)) {
      Reflect.set(target, key, undefined, this.node);
    } else {
      throw new TypeError(`Cannot delete "${String(key)}" from a node`);
    }

    return true;
  }

  get(target: object, key: string | symbol, receiver: unknown): unknown {
    return isCustomKey(key) ? internals.getCustomProperty(this.node, key) : Reflect.get(target, key, receiver);
  }

  getOwnPropertyDescriptor(target: object, key: string | symbol): PropertyDescriptor | undefined {
    // Report own properties as data properties, so spread and `Object.keys()` work as if it is a plain object.
    return internals.hasOwnKey(this.node, key)
      ? {
          configurable: true,
          enumerable: true,
          value: this.get(target, key, this.node),
          writable: key !== '@id'
        }
      : undefined;
  }

  has(target: object, key: string | symbol): boolean {
    return isCustomKey(key) || STANDARD_KEYS.has(key) ? internals.hasOwnKey(this.node, key) : Reflect.has(target, key);
  }

  ownKeys(): string[] {
    return internals.ownKeys(this.node);
  }

  preventExtensions(): never {
    throw new TypeError('Cannot prevent extensions on a node');
  }

  set(target: object, key: string | symbol, value: unknown, receiver: unknown): boolean {
    if (receiver !== this.node) {
      // Objects inheriting from the node (e.g. Object.create(node)) do not modify the node.
      return Reflect.set(target, key, value, receiver);
    } else if (isCustomKey(key)) {
      internals.setCustomProperty(this.node, key, value);

      return true;
    } else if (SETTABLE_STANDARD_KEYS.has(key)) {
      return Reflect.set(target, key, value, receiver);
    }

    throw new TypeError(`Cannot set "${String(key)}" of a node`);
  }

  setPrototypeOf(): never {
    throw new TypeError('Cannot set prototype on a node');
  }
}

/** Returns a proxy as `this`, so fields (including private fields) of subclasses are installed on the proxy. */
class ProxyBase {
  constructor(handler: ProxyHandler<object>) {
    return new Proxy(Object.create(new.target.prototype), handler);
  }
}

/**
 * Node of the graph.
 *
 * - Behaves like a plain object: standard properties are accessors, custom properties are accessed as normal properties
 * - Locked by default, it can only be modified while it is unlocked by the graph (i.e. inside the updater)
 * - All properties, including values inside containers, are checkpointed/restored by `[Symbol.checkpoint]()` and
 *   `[Symbol.restore]()` of `@compulim/undoability`
 * - All inputs are validated, do not trust TypeScript
 *
 * Standard properties:
 * - "@id", required, set at constructor, permanent
 * - "@type", required, `Set<string>` with at least 1 value, defaults to "Thing"
 * - "identifier", optional, `Set<NodeIdentifier>`, must not contain "@id"
 * - "hasPart"/"isPartOf", optional, `Set<NodeIdentifier>`, journaled for auto-inversing by the graph
 * - "temporal", optional, frozen `Date`
 *
 * Other string keys are custom properties, their values must be arrays of primitives.
 *
 * Optional set properties are reported as absent when they are empty. While unlocked, their getters always return
 * a set, so they can be modified in-place.
 */
class Node extends ProxyBase {
  // Custom properties.
  [key: string]: unknown;

  // Standard properties are accessors defined on the prototype in the static block below. They are declared as fields,
  // so TypeScript keep them when the node is spread, the proxy reports them as own properties.
  /** "@id" of the node, it is permanent and cannot be changed. */
  declare readonly '@id': NodeIdentifier;
  /** Types of the node, must have at least 1 value. */
  declare '@type': Set<string>;
  /** "@id" of nodes owning this node (list of parent), automatically inversed with "hasPart". */
  declare isPartOf: Set<NodeIdentifier> | undefined;
  /** "@id" of nodes owned by this node (list of children), automatically inversed with "isPartOf". */
  declare hasPart: Set<NodeIdentifier> | undefined;
  /** Aliasing identifiers, must not contain "@id". */
  declare identifier: Set<NodeIdentifier> | undefined;
  /** Frozen date for sorting purpose. */
  declare temporal: Date | undefined;

  constructor(id: NodeIdentifier) {
    const handler = new NodeProxyHandler();

    super(handler);

    handler.node = this;
    this.#atId = parse(nodeIdentifierSchema, id);
  }

  static {
    internals.addPart = (node, key, partId) =>
      addIdentifier((node.#parts[key].set ??= createNodeIdentifierSet()), partId);
    internals.assertValid = node => node.#assertValid();
    internals.deletePart = (node, key, partId) => {
      const { set } = node.#parts[key];

      return !!set && deleteIdentifier(set, partId);
    };
    internals.getCustomProperty = (node, key) => node.#customProperties.get(key)?.exposed;
    internals.hasOwnKey = (node, key) => node.#hasOwnProperty(key);
    internals.lock = node => node.#lock();
    internals.ownKeys = node => node.#ownKeys();
    internals.setCustomProperty = (node, key, value) => node.#setCustomProperty(key, value);
    internals.unlock = node => node.#unlock();

    Object.defineProperties(Node.prototype, {
      // No setter for @id because it is permanent and cannot be changed.
      '@id': {
        get(this: Node) {
          return this.#atId;
        }
      },
      '@type': {
        get(this: Node) {
          return this.#atType;
        },
        set(this: Node, value: unknown) {
          this.#setAtType(value);
        }
      },
      isPartOf: {
        get(this: Node) {
          return this.#getPartSet('isPartOf');
        },
        set(this: Node, value: unknown) {
          this.#setPartSet('isPartOf', value);
        }
      },
      hasPart: {
        get(this: Node) {
          return this.#getPartSet('hasPart');
        },
        set(this: Node, value: unknown) {
          this.#setPartSet('hasPart', value);
        }
      },
      identifier: {
        get(this: Node) {
          return this.#getIdentifier();
        },
        set(this: Node, value: unknown) {
          this.#setIdentifier(value);
        }
      },
      temporal: {
        get(this: Node) {
          return this.#temporal;
        },
        set(this: Node, value: unknown) {
          this.#setTemporal(value);
        }
      }
    });
  }

  #isLocked = true;

  #lock(): NodeChanges {
    if (this.#isLocked) {
      throw new Error('Node is already locked');
    }

    this.#isLocked = true;

    return { hasPart: stopRecording(this.#parts.hasPart), isPartOf: stopRecording(this.#parts.isPartOf) };
  }

  #unlock(): void {
    if (!this.#isLocked) {
      throw new Error('Node is already unlocked');
    }

    this.#isLocked = false;

    // Userland can only modify part sets while they are being recorded.
    for (const slot of Object.values(this.#parts)) {
      slot.set && (slot.stopRecording = recordChanges(slot.set));
    }
  }

  #assertLocked(): void {
    if (!this.#isLocked) {
      throw new Error('Node cannot be checkpointed or restored while it is being updated');
    }
  }

  #assertUnlocked(): void {
    if (this.#isLocked) {
      throw new Error('Node can only be modified inside its updater');
    }
  }

  #assertValid(): void {
    if (!this.#atType.size) {
      throw new Error('"@type" must have at least 1 value');
    }

    for (const key of PART_KEYS) {
      const { set } = this.#parts[key];

      if (set?.size && (set.has(this.#atId) || this.#identifier?.values().some(identifier => set.has(identifier)))) {
        throw new Error(`"${key}" property must not contains "@id" or "identifier" of this node`);
      }
    }
  }

  #hasOwnProperty(key: string | symbol): boolean {
    switch (key) {
      case '@id':
      case '@type':
        return true;

      case 'identifier':
        return !!this.#identifier?.size;

      case 'hasPart':
      case 'isPartOf':
        return !!this.#parts[key].set?.size;

      case 'temporal':
        return !!this.#temporal;
    }

    return isCustomKey(key) && this.#customProperties.has(key);
  }

  #ownKeys(): string[] {
    const keys = ['@id', '@type'];

    for (const key of OPTIONAL_STANDARD_KEYS) {
      this.#hasOwnProperty(key) && keys.push(key as string);
    }

    for (const key of this.#customProperties.keys()) {
      keys.push(key);
    }

    return keys;
  }

  [UndoableSymbol.checkpoint](): void {
    this.#assertLocked();

    this.#customProperties[UndoableSymbol.checkpoint]();

    for (const { values } of this.#customProperties.values()) {
      values[UndoableSymbol.checkpoint]();
    }

    checkpointLockableSet(this.#atType);
    this.#identifier && checkpointLockableSet(this.#identifier);

    for (const { set } of Object.values(this.#parts)) {
      set && checkpointNodeIdentifierSet(set);
    }

    this.#savedTemporal = undefined;
  }

  [UndoableSymbol.restore](): void {
    this.#assertLocked();

    // Restore the map first, so values of deleted properties are also restored.
    this.#customProperties[UndoableSymbol.restore]();

    for (const { values } of this.#customProperties.values()) {
      values[UndoableSymbol.restore]();
    }

    restoreLockableSet(this.#atType);
    this.#identifier && restoreLockableSet(this.#identifier);

    for (const { set } of Object.values(this.#parts)) {
      set && restoreNodeIdentifierSet(set);
    }

    if (this.#savedTemporal) {
      this.#temporal = this.#savedTemporal.value;
      this.#savedTemporal = undefined;
    }
  }

  #customProperties = createUndoableMap<string, CustomProperty>();

  #createCustomProperty(): CustomProperty {
    const values = createUndoableArray<CustomPropertyValue>();
    const exposed: CustomPropertyValue[] = new Proxy(values, {
      defineProperty: (target, key, descriptor) => {
        this.#assertUnlocked();
        key === 'length' || !('value' in descriptor) || assertCustomPropertyValue(descriptor.value);

        return Reflect.defineProperty(target, key, descriptor);
      },
      deleteProperty: (target, key) => {
        this.#assertUnlocked();

        return Reflect.deleteProperty(target, key);
      },
      set: (target, key, value, receiver) => {
        if (receiver !== exposed) {
          return Reflect.set(target, key, value, receiver);
        }

        this.#assertUnlocked();
        key === 'length' || assertCustomPropertyValue(value);

        return Reflect.set(target, key, value);
      }
    });

    return { exposed, values };
  }

  #setCustomProperty(key: string, value: unknown): void {
    // Bulk editing of content of custom properties.
    this.#assertUnlocked();

    if (typeof value === 'undefined') {
      this.#customProperties.delete(key);

      return;
    } else if (!Array.isArray(value)) {
      throw new TypeError(`Value of custom property "${key}" must be an array`);
    }

    let property = this.#customProperties.get(key);

    if (property?.exposed === value) {
      return;
    }

    // Copy before modifying, the value could be our own array.
    const nextValues: CustomPropertyValue[] = Array.from(value, value => {
      assertCustomPropertyValue(value);

      return value;
    });

    if (!property) {
      property = this.#createCustomProperty();
      this.#customProperties.set(key, property);
    }

    // UndoableArray does not have clear(), truncate it instead, the truncation is checkpointable.
    const { values } = property;

    values.length = 0;

    for (const value of nextValues) {
      values.push(value);
    }
  }

  // Internally, we store NodeIdentifierSet, but externally, it operates like Set<NodeIdentifier>.
  #parts: Readonly<Record<PartKey, PartSlot>> = Object.freeze({
    hasPart: { set: undefined, stopRecording: undefined },
    isPartOf: { set: undefined, stopRecording: undefined }
  });

  #getPartSet(key: PartKey): NodeIdentifierSet | undefined {
    const slot = this.#parts[key];

    if (this.#isLocked) {
      return slot.set?.size ? slot.set : undefined;
    } else if (!slot.set) {
      // Always available while unlocked, so it can be modified in-place.
      slot.set = createNodeIdentifierSet();
      slot.stopRecording = recordChanges(slot.set);
    }

    return slot.set;
  }

  #setPartSet(key: PartKey, value: unknown): void {
    this.#assertUnlocked();

    const set = this.#getPartSet(key) as NodeIdentifierSet;

    // Modifies via public methods, so changes are recorded, add() validates.
    replaceSetValues(set, value, key);
  }

  #atId: NodeIdentifier;

  #atType: LockableSet<string> = createLockableSet(
    { assertWritable: () => this.#assertUnlocked(), validate: validateType },
    ['Thing']
  );

  #setAtType(value: unknown): void {
    this.#assertUnlocked();
    replaceSetValues(this.#atType, value, '@type');
  }

  #identifier: LockableSet<NodeIdentifier> | undefined;

  #getIdentifierSet(): LockableSet<NodeIdentifier> {
    return (this.#identifier ??= createLockableSet({
      assertWritable: () => this.#assertUnlocked(),
      validate: value => {
        const identifier = parse(nodeIdentifierSchema, value);

        if (identifier === this.#atId) {
          throw new Error('Value of "@id" must not appear in the "identifier" property');
        }

        return identifier;
      }
    }));
  }

  #getIdentifier(): LockableSet<NodeIdentifier> | undefined {
    if (this.#isLocked) {
      return this.#identifier?.size ? this.#identifier : undefined;
    }

    // Always available while unlocked, so it can be modified in-place.
    return this.#getIdentifierSet();
  }

  #setIdentifier(value: unknown): void {
    this.#assertUnlocked();
    replaceSetValues(this.#getIdentifierSet(), value, 'identifier');
  }

  #temporal: Date | undefined;
  /** Value of "temporal" at the last checkpoint, `undefined` if not modified since then. */
  #savedTemporal: { readonly value: Date | undefined } | undefined;

  #setTemporal(value: unknown): void {
    this.#assertUnlocked();

    if (value === this.#temporal) {
      return;
    }

    let nextValue: Date | undefined;

    if (typeof value !== 'undefined') {
      // Brand check, throws if it is not a Date.
      const time = Date.prototype.getTime.call(value);

      if (Number.isNaN(time)) {
        throw new TypeError('"temporal" must be a valid date');
      }

      nextValue = Object.freeze(new FrozenDate(time));
    }

    this.#savedTemporal ??= Object.freeze({ value: this.#temporal });
    this.#temporal = nextValue;
  }
}

const { addPart, assertValid, deletePart, lock, unlock } = internals;

export { addPart, assertValid, deletePart, lock, Node, unlock, type NodeChanges, type PartKey };
