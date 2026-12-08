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
  recordChanges as recordChangesNodeIdentifierSet,
  restore as restoreNodeIdentifierSet,
  validate as validateNodeIdentifier,
  type NodeIdentifierSet,
  type NodeIdentifierSetChanges
} from './NodeIdentifierSet.ts';
import { EMPTY_SET } from './noOp.ts';
import FrozenDate from './private/FrozenDate.ts';
import { createLockableSet, type LockableSet } from './private/LockableSet.ts';
import { replaceArrayValues, replaceSetValues } from './private/replaceValues.ts';
import { nodeIdentifierSchema, type NodeIdentifier } from './schema/NodeIdentifier.ts';

type CustomPropertyValue = boolean | number | string;

type CustomProperty = {
  /** Values of the property, checkpointable. */
  readonly values: UndoableArray<CustomPropertyValue>;
  /** Values exposed to userland, obeys the lock and validates values before forwarding to `values`. */
  readonly exposed: CustomPropertyValue[];
};

type PartKey = 'hasPart' | 'isPartOf';

type OptionalSetKey = 'identifier' | PartKey;

type SetKey = '@type' | OptionalSetKey;

/** Net changes of "hasPart" and "isPartOf" made while the node was unlocked. */
type NodeChanges = {
  readonly hasPart: NodeIdentifierSetChanges;
  readonly isPartOf: NodeIdentifierSetChanges;
};

type NodeInternals = {
  /**
   * Adds the identifier to "hasPart" or "isPartOf" of the locked node, the set is created if absent.
   *
   * @returns `true` if the identifier was added, otherwise, `false`.
   */
  addPart(node: Node, key: PartKey, identifier: NodeIdentifier): boolean;
  /**
   * Deletes the identifier from "hasPart" or "isPartOf" of the locked node, the set is removed if emptied.
   *
   * @returns `true` if the identifier was deleted, otherwise, `false`.
   */
  deletePart(node: Node, key: PartKey, identifier: NodeIdentifier): boolean;
  /**
   * Unlocks the node, calls `fn` to modify it, then locks it, even if `fn` throws.
   *
   * After `fn` returned, emptied optional sets and custom properties are removed. Then, throws if constraints which
   * cannot be checked on write are not met, i.e. "@type" must not be empty, custom properties must not contain holes.
   * The node is not restored, the caller should restore it.
   *
   * @returns Changes of "hasPart" and "isPartOf" made by `fn`.
   */
  update(node: Node, fn: () => void): NodeChanges;
};

// Friend functions which can access private fields, populated by the static block of `Node`.
const internals = {} as NodeInternals;

const NO_CHANGES: NodeIdentifierSetChanges = Object.freeze({ added: EMPTY_SET, removed: EMPTY_SET });

const PART_KEYS = Object.freeze(['hasPart', 'isPartOf'] as const);

const OPTIONAL_SET_KEYS = Object.freeze(['identifier', ...PART_KEYS] as const);

/** Standard properties which are sets, they share the same getter/setter logic. */
const SET_KEYS = Object.freeze(['@type', 'identifier', ...PART_KEYS] as const);

/** Standard properties which can be absent, in the order of enumeration. */
const OPTIONAL_STANDARD_KEYS = Object.freeze(['identifier', 'hasPart', 'isPartOf', 'temporal'] as const);

const STANDARD_KEYS = Object.freeze(['@id', '@type', ...OPTIONAL_STANDARD_KEYS] as const);

/** Standard properties with a setter. */
const SETTABLE_STANDARD_KEYS = Object.freeze(['@type', ...OPTIONAL_STANDARD_KEYS] as const);

function assertCustomPropertyValue(value: unknown): asserts value is CustomPropertyValue {
  if (typeof value !== 'boolean' && typeof value !== 'string' && (typeof value !== 'number' || Number.isNaN(value))) {
    throw new TypeError('Value of custom property must be a boolean, number, or string');
  }
}

function validateCustomPropertyValue(value: unknown): CustomPropertyValue {
  assertCustomPropertyValue(value);

  return value;
}

/** Custom properties are any string keys other than standard properties and members of `Node`. */
function isCustomKey(key: string | symbol): key is string {
  return typeof key === 'string' && key !== '@context' && !(key in Node.prototype);
}

function validateType(value: unknown): string {
  if (typeof value !== 'string' || !value) {
    throw new TypeError('Value of "@type" must be a non-empty string');
  }

  return value;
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
 * - "@type", required, `Set<string>`, defaults to "Thing", must have at least 1 value after the updater returned
 * - "identifier", optional, `Set<NodeIdentifier>`, must not contain "@id"
 * - "hasPart"/"isPartOf", optional, `Set<NodeIdentifier>`, journaled for auto-inversing by the graph, must not contain
 *   "@id" or "identifier", checked on write, e.g. to move a value from "hasPart" to "identifier", delete it first
 * - "temporal", optional, frozen `Date`
 *
 * Other string keys are custom properties, their values must be arrays of primitives. Arrays could be modified in-place,
 * array methods could leave holes temporarily (e.g. `splice()`), so holes are checked after the updater returned.
 *
 * Properties backed by a container (set or array):
 * - Getter returns the internal container, or `undefined` if absent, getters never create an absent container
 * - Setting a set/array copies its values into the internal container, which is created if absent
 * - Setting `undefined` removes the internal container
 * - After the updater returned, emptied optional containers are removed, so getters return `undefined`
 *
 * To add a value to an absent container, assign one first, e.g. `node.hasPart ??= new Set()`, then `node.hasPart.add()`.
 */
class Node extends ProxyBase {
  // Custom properties.
  [key: string]: unknown;

  // Standard properties are accessors defined on the prototype in the static block below. They are declared as fields,
  // so TypeScript keep them when the node is spread, the proxy reports them as own properties.
  /** "@id" of the node, it is permanent and cannot be changed. */
  declare readonly '@id': NodeIdentifier;
  /** Types of the node, must have at least 1 value after the updater returned. */
  declare '@type': Set<string>;
  /** "@id" of nodes owning this node (list of parent), automatically inversed with "hasPart". */
  declare isPartOf: Set<NodeIdentifier> | undefined;
  /** "@id" of nodes owned by this node (list of children), automatically inversed with "isPartOf". */
  declare hasPart: Set<NodeIdentifier> | undefined;
  /** Aliasing identifiers, must not contain "@id". */
  declare identifier: Set<NodeIdentifier> | undefined;
  /** Frozen date for sorting purpose. */
  declare temporal: Date | undefined;

  /**
   * Traps operations on the node, so custom properties can be accessed as if they were normal properties.
   *
   * Each node has its own handler instance, traps are shared via the prototype.
   */
  static #ProxyHandler = class NodeProxyHandler implements ProxyHandler<object> {
    node!: Node;

    defineProperty(): never {
      throw new TypeError('Cannot define property on a node, set the property instead');
    }

    deleteProperty(target: object, key: string | symbol): boolean {
      if (isCustomKey(key)) {
        this.node.#setCustomProperty(key, undefined);
      } else if (OPTIONAL_STANDARD_KEYS.includes(key as any)) {
        Reflect.set(target, key, undefined, this.node);
      } else {
        throw new TypeError(`Cannot delete "${String(key)}" from a node`);
      }

      return true;
    }

    get(target: object, key: string | symbol, receiver: unknown): unknown {
      return isCustomKey(key) ? this.node.#customProperties.get(key)?.exposed : Reflect.get(target, key, receiver);
    }

    getOwnPropertyDescriptor(target: object, key: string | symbol): PropertyDescriptor | undefined {
      // Report own properties as data properties, so spread and `Object.keys()` work as if it is a plain object.
      return this.node.#hasOwnProperty(key)
        ? {
            configurable: true,
            enumerable: true,
            value: this.get(target, key, this.node),
            writable: key !== '@id'
          }
        : undefined;
    }

    has(target: object, key: string | symbol): boolean {
      return isCustomKey(key) || STANDARD_KEYS.includes(key as any)
        ? this.node.#hasOwnProperty(key)
        : Reflect.has(target, key);
    }

    ownKeys(): string[] {
      return this.node.#ownKeys();
    }

    preventExtensions(): never {
      throw new TypeError('Cannot prevent extensions on a node');
    }

    set(target: object, key: string | symbol, value: unknown, receiver: unknown): boolean {
      if (receiver !== this.node) {
        // Objects inheriting from the node (e.g. Object.create(node)) do not modify the node.
        return Reflect.set(target, key, value, receiver);
      } else if (isCustomKey(key)) {
        this.node.#setCustomProperty(key, value);

        return true;
      } else if (SETTABLE_STANDARD_KEYS.includes(key as any)) {
        return Reflect.set(target, key, value, receiver);
      }

      throw new TypeError(`Cannot set "${String(key)}" of a node`);
    }

    setPrototypeOf(): never {
      throw new TypeError('Cannot set prototype on a node');
    }
  };

  constructor(id: NodeIdentifier) {
    const handler = new Node.#ProxyHandler();

    super(handler);

    handler.node = this;
    this.#atId = parse(nodeIdentifierSchema, id);
  }

  static {
    internals.addPart = (node, key, identifier) => node.#addPart(key, identifier);
    internals.deletePart = (node, key, identifier) => node.#deletePart(key, identifier);
    internals.update = (node, fn) => node.#update(fn);

    const descriptors: PropertyDescriptorMap = {
      // No setter for @id because it is permanent and cannot be changed.
      '@id': {
        get(this: Node) {
          return this.#atId;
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
    };

    for (const key of SET_KEYS) {
      descriptors[key] = {
        get(this: Node) {
          return this.#hasSet(key) ? this.#getSet(key) : undefined;
        },
        set(this: Node, value: unknown) {
          this.#setSet(key, value);
        }
      };
    }

    Object.defineProperties(Node.prototype, descriptors);
  }

  #isUpdating = false;

  /** Stops recording changes made by userland to "hasPart"/"isPartOf", only set while the node is unlocked. */
  #stopRecording: Record<PartKey, (() => NodeIdentifierSetChanges) | undefined> = {
    hasPart: undefined,
    isPartOf: undefined
  };

  #update(fn: () => void): NodeChanges {
    if (this.#isUpdating) {
      throw new Error('Node is already being updated');
    }

    this.#isUpdating = true;

    // Userland can only modify part sets while they are being recorded.
    for (const key of PART_KEYS) {
      const set = this.#parts[key];

      set && this.#startRecordingPart(key, set);
    }

    let changes: NodeChanges;
    let modifiedCustomKeys: Set<string> | undefined;

    try {
      fn();
    } finally {
      // Values added to a removed set via a stale reference are discarded, before the recording stops.
      for (const key of OPTIONAL_SET_KEYS) {
        this.#presence[key] || this.#getSet(key)?.clear();
      }

      this.#isUpdating = false;

      changes = { hasPart: this.#stopRecordingPart('hasPart'), isPartOf: this.#stopRecordingPart('isPartOf') };
      modifiedCustomKeys = this.#modifiedCustomKeys;
      this.#modifiedCustomKeys = undefined;

      // Emptied containers are removed, so getters return `undefined`.
      for (const key of OPTIONAL_SET_KEYS) {
        this.#presence[key] && !this.#getSet(key)?.size && this.#setPresence(key, false);
      }

      for (const key of modifiedCustomKeys ?? []) {
        this.#customProperties.get(key)?.values.length === 0 && this.#customProperties.delete(key);
      }
    }

    // Constraints which cannot be checked on write are checked after `fn` returned.
    if (!this.#atType.size) {
      throw new Error('"@type" must have at least 1 value');
    }

    // Array methods could leave holes temporarily (e.g. `splice()`), so holes are checked after `fn` returned.
    // Only modified arrays are checked, deleted properties are skipped.
    for (const key of modifiedCustomKeys ?? []) {
      const values = this.#customProperties.get(key)?.values ?? [];

      for (let index = 0, { length } = values; index < length; index++) {
        if (!Object.hasOwn(values, index)) {
          throw new TypeError(`Custom property "${key}" must not contain holes`);
        }
      }
    }

    return changes;
  }

  #startRecordingPart(key: PartKey, set: NodeIdentifierSet): void {
    this.#stopRecording[key] = recordChangesNodeIdentifierSet(set);
  }

  #stopRecordingPart(key: PartKey): NodeIdentifierSetChanges {
    const stopRecording = this.#stopRecording[key];

    this.#stopRecording[key] = undefined;

    return stopRecording?.() ?? NO_CHANGES;
  }

  #assertLocked(): void {
    if (this.#isUpdating) {
      throw new Error('Node cannot be checkpointed or restored while it is being updated');
    }
  }

  #assertUnlocked(): void {
    if (!this.#isUpdating) {
      throw new Error('Node can only be modified inside its updater');
    }
  }

  #hasOwnProperty(key: string | symbol): boolean {
    if (key === '@id') {
      return true;
    } else if (key === 'temporal') {
      return !!this.#temporal;
    } else if (SET_KEYS.includes(key as any)) {
      return this.#hasSet(key as SetKey);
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

    this.#atType[UndoableSymbol.checkpoint]();
    this.#identifier?.[UndoableSymbol.checkpoint]();

    for (const set of Object.values(this.#parts)) {
      set && checkpointNodeIdentifierSet(set);
    }

    this.#savedPresence = undefined;
    this.#releaseAbsentSets();
    this.#savedTemporal = undefined;
  }

  [UndoableSymbol.restore](): void {
    this.#assertLocked();

    // Restore the map first, so values of deleted properties are also restored.
    this.#customProperties[UndoableSymbol.restore]();

    for (const { values } of this.#customProperties.values()) {
      values[UndoableSymbol.restore]();
    }

    this.#atType[UndoableSymbol.restore]();
    this.#identifier?.[UndoableSymbol.restore]();

    for (const set of Object.values(this.#parts)) {
      set && restoreNodeIdentifierSet(set);
    }

    if (this.#savedPresence) {
      this.#presence = { ...this.#savedPresence };
      this.#savedPresence = undefined;
    }

    // Sets present at the last checkpoint are never released, sets absent at the last checkpoint are released.
    this.#releaseAbsentSets();

    if (this.#savedTemporal) {
      this.#temporal = this.#savedTemporal.value;
      this.#savedTemporal = undefined;
    }
  }

  #customProperties = createUndoableMap<string, CustomProperty>();

  /** Keys of custom properties modified in-place while the node is unlocked, to be checked for holes. */
  #modifiedCustomKeys: Set<string> | undefined;

  #markCustomPropertyModified(key: string): void {
    (this.#modifiedCustomKeys ??= new Set()).add(key);
  }

  #createCustomProperty(key: string): CustomProperty {
    const values = createUndoableArray<CustomPropertyValue>();
    const exposed: CustomPropertyValue[] = new Proxy(values, {
      defineProperty: (target, index, descriptor) => {
        this.#assertUnlocked();

        if ('get' in descriptor || 'set' in descriptor) {
          throw new TypeError('Cannot define accessor on a custom property');
        }

        index === 'length' || !('value' in descriptor) || assertCustomPropertyValue(descriptor.value);
        this.#markCustomPropertyModified(key);

        return Reflect.defineProperty(target, index, descriptor);
      },
      deleteProperty: (target, index) => {
        this.#assertUnlocked();
        this.#markCustomPropertyModified(key);

        return Reflect.deleteProperty(target, index);
      },
      set: (target, index, value, receiver) => {
        if (receiver !== exposed) {
          return Reflect.set(target, index, value, receiver);
        }

        this.#assertUnlocked();
        index === 'length' || assertCustomPropertyValue(value);
        this.#markCustomPropertyModified(key);

        return Reflect.set(target, index, value);
      }
    });

    return { exposed, values };
  }

  /** Atomically sets or deletes the custom property, if validation failed, the node is not modified. */
  #setCustomProperty(key: string, value: unknown): void {
    this.#assertUnlocked();
    // Set to an empty array, it should be removed after the updater returned.
    this.#markCustomPropertyModified(key);

    if (typeof value === 'undefined') {
      this.#customProperties.delete(key);

      return;
    } else if (!Array.isArray(value)) {
      throw new TypeError(`Value of custom property "${key}" must be an array`);
    }

    const property = this.#customProperties.get(key);

    if (property?.exposed === value) {
      return;
    } else if (property) {
      // Writes to the underlying array, `value` cannot be the underlying array as it is never exposed.
      replaceArrayValues(property.values, value, validateCustomPropertyValue);
    } else {
      const property = this.#createCustomProperty(key);

      // Add the property after its values are validated, so a failed validation does not leave an empty property.
      replaceArrayValues(property.values, value, validateCustomPropertyValue);
      this.#customProperties.set(key, property);
    }
  }

  #atId: NodeIdentifier;

  // "@type" is required, it is created eagerly. Other sets are optional, they are created lazily to save memory.
  #atType: LockableSet<string> = createLockableSet(
    { assertWritable: () => this.#assertUnlocked(), validate: validateType },
    ['Thing']
  );

  #identifier: LockableSet<NodeIdentifier> | undefined;

  // Internally, "hasPart"/"isPartOf" are NodeIdentifierSet, but externally, they operate like Set<NodeIdentifier>.
  #parts: Record<PartKey, NodeIdentifierSet | undefined> = { hasPart: undefined, isPartOf: undefined };

  /** Returns the set without creating it. */
  #getSet(key: SetKey): Set<unknown> | undefined {
    return key === '@type' ? this.#atType : key === 'identifier' ? this.#identifier : this.#parts[key];
  }

  /** Returns the set, absent optional set is created. */
  #getOrCreateSet(key: SetKey): Set<unknown> {
    return (
      this.#getSet(key) ??
      // Required "@type" is never absent, only optional sets are created.
      (key === 'identifier'
        ? (this.#identifier = this.#createIdentifierSet())
        : this.#getOrCreatePartSet(key as PartKey))
    );
  }

  /**
   * Presence of optional sets.
   *
   * A removed set is emptied and kept until the next checkpoint or restore, so it can be restored and its changes are
   * recorded. Therefore, presence is tracked separately from the set instance.
   */
  #presence: Record<OptionalSetKey, boolean> = { hasPart: false, identifier: false, isPartOf: false };
  /** Presence at the last checkpoint, `undefined` if not modified since then. */
  #savedPresence: Readonly<Record<OptionalSetKey, boolean>> | undefined;

  #setPresence(key: OptionalSetKey, present: boolean): void {
    if (this.#presence[key] !== present) {
      this.#savedPresence ??= Object.freeze({ ...this.#presence });
      this.#presence[key] = present;
    }
  }

  /** Releases instances of absent sets to save memory, must be called after checkpoint or restore. */
  #releaseAbsentSets(): void {
    this.#presence.identifier || (this.#identifier = undefined);
    this.#presence.hasPart || (this.#parts.hasPart = undefined);
    this.#presence.isPartOf || (this.#parts.isPartOf = undefined);
  }

  /** Returns `true` if the set-typed property is present, required "@type" is always present. */
  #hasSet(key: SetKey): boolean {
    return key === '@type' || this.#presence[key];
  }

  /** Atomically replaces values of the set, if validation failed, the node is not modified. */
  #setSet(key: SetKey, value: unknown): void {
    this.#assertUnlocked();

    if (key === '@type') {
      // Required "@type" is never removed, setting `undefined` clears it, it must be refilled before the updater returned.
      replaceSetValues(this.#atType, value, key, validateType);
    } else if (typeof value === 'undefined') {
      // Empties the set, so removal of values are recorded, the instance is kept until the next checkpoint or restore.
      this.#getSet(key)?.clear();
      this.#setPresence(key, false);
    } else {
      // An absent set may have an empty instance kept, otherwise, a new instance is created.
      const set = this.#getOrCreateSet(key);

      // Values are replaced in-place atomically, the set instance is never replaced.
      replaceSetValues(set, value, key, next => this.#validateSetValue(key, set, next));
      this.#setPresence(key, true);
    }
  }

  #createIdentifierSet(): LockableSet<NodeIdentifier> {
    return createLockableSet({
      assertWritable: () => this.#assertUnlocked(),
      validate: value => this.#validateIdentifier(value)
    });
  }

  #validateIdentifier(value: unknown): NodeIdentifier {
    const identifier = parse(nodeIdentifierSchema, value);

    if (identifier === this.#atId) {
      throw new Error('Value of "@id" must not appear in the "identifier" property');
    } else if (this.#parts.hasPart?.has(identifier) || this.#parts.isPartOf?.has(identifier)) {
      throw new Error('Value of "hasPart" or "isPartOf" must not appear in the "identifier" property');
    }

    return identifier;
  }

  /** Throws if the value cannot be added to the set, same validation as `set.add()`, without modifying the set. */
  #validateSetValue(key: SetKey, set: Set<unknown>, value: unknown): void {
    key === '@type'
      ? validateType(value)
      : key === 'identifier'
        ? this.#validateIdentifier(value)
        : validateNodeIdentifier(set as NodeIdentifierSet, value);
  }

  #addPart(key: PartKey, identifier: NodeIdentifier): boolean {
    const added = addIdentifier(this.#getOrCreatePartSet(key), identifier);

    this.#setPresence(key, true);

    return added;
  }

  #deletePart(key: PartKey, identifier: NodeIdentifier): boolean {
    const set = this.#parts[key];

    if (!set || !deleteIdentifier(set, identifier)) {
      return false;
    }

    set.size || this.#setPresence(key, false);

    return true;
  }

  #getOrCreatePartSet(key: PartKey): NodeIdentifierSet {
    let set = this.#parts[key];

    if (!set) {
      set = this.#parts[key] = createNodeIdentifierSet(undefined, identifier => {
        if (identifier === this.#atId || this.#identifier?.has(identifier)) {
          throw new Error(`"${key}" property must not contain "@id" or "identifier" of this node`);
        }
      });

      // Created by userland while unlocked, changes must be recorded. Created by graph (addPart) while locked.
      this.#isUpdating && this.#startRecordingPart(key, set);
    }

    return set;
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

const { addPart, deletePart, update } = internals;

export { addPart, deletePart, Node, update, type NodeChanges, type PartKey };
