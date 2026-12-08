import {
  createUndoableArray,
  createUndoableMap,
  Symbol as UndoableSymbol,
  type UndoableArray
} from '@compulim/undoability';
import { parse } from 'valibot';
import {
  checkpoint as checkpointNodeIdentifierSet,
  create as createNodeIdentifierSet,
  recordChanges,
  restore as restoreNodeIdentifierSet,
  validate as validateNodeIdentifier,
  type NodeIdentifierSet,
  type NodeIdentifierSetChanges
} from './NodeIdentifierSet.ts';
import { EMPTY_SET } from './noOp.ts';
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

type SetKey = '@type' | 'identifier' | PartKey;

/** Net changes of "hasPart" and "isPartOf" made while the node was unlocked. */
type NodeChanges = {
  readonly hasPart: NodeIdentifierSetChanges;
  readonly isPartOf: NodeIdentifierSetChanges;
};

type NodeInternals = {
  /**
   * Returns "hasPart" or "isPartOf" set of the node, creates it if absent.
   *
   * The set must be modified via `addIdentifier()`/`deleteIdentifier()`, which bypass permission check.
   */
  getOrCreatePartSet(node: Node, key: PartKey): NodeIdentifierSet;
  /**
   * Unlocks the node, calls `fn` to modify it, then locks it, even if `fn` throws.
   *
   * After `fn` returned, throws if constraints which cannot be checked on write are not met, e.g. "@type" must not be
   * empty.
   *
   * @returns Changes of "hasPart" and "isPartOf" made by `fn`.
   */
  update(node: Node, fn: () => void): NodeChanges;
};

// Friend functions which can access private fields, populated by the static block of `Node`.
const internals = {} as NodeInternals;

const NO_CHANGES: NodeIdentifierSetChanges = Object.freeze({ added: EMPTY_SET, removed: EMPTY_SET });

const PART_KEYS = Object.freeze(['hasPart', 'isPartOf'] as const);

/** Standard properties which are sets, they share the same getter/setter logic. */
const SET_KEYS: ReadonlySet<string | symbol> = Object.freeze(new Set<SetKey>(['@type', 'identifier', ...PART_KEYS]));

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
 * - "@type", required, `Set<string>` with at least 1 value, defaults to "Thing"
 * - "identifier", optional, `Set<NodeIdentifier>`, must not contain "@id"
 * - "hasPart"/"isPartOf", optional, `Set<NodeIdentifier>`, journaled for auto-inversing by the graph, must not contain
 *   "@id" or "identifier", checked on write, e.g. to move a value from "hasPart" to "identifier", delete it first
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
      } else if (OPTIONAL_STANDARD_KEYS.has(key)) {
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
      return isCustomKey(key) || STANDARD_KEYS.has(key) ? this.node.#hasOwnProperty(key) : Reflect.has(target, key);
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
      } else if (SETTABLE_STANDARD_KEYS.has(key)) {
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
    internals.getOrCreatePartSet = (node, key) => node.#getOrCreatePart(key);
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

    for (const key of SET_KEYS as ReadonlySet<SetKey>) {
      descriptors[key] = {
        get(this: Node) {
          if (!this.#isLocked) {
            // While unlocked, the set is always available, so it can be modified in-place.
            return this.#getOrCreateSet(key);
          }

          // While locked, empty optional set is reported as absent.
          return this.#hasSet(key) ? this.#getSet(key) : undefined;
        },
        set(this: Node, value: unknown) {
          this.#assertUnlocked();

          // Clearing an absent optional set is no-op, so it is not created.
          const set = typeof value === 'undefined' && key !== '@type' ? this.#getSet(key) : this.#getOrCreateSet(key);

          // Values are replaced in-place atomically, the set instance is never replaced.
          set && replaceSetValues(set, value, key, next => this.#validateSetValue(key, set, next));
        }
      };
    }

    Object.defineProperties(Node.prototype, descriptors);
  }

  #isLocked = true;

  /** Stops recording changes made by userland to "hasPart"/"isPartOf", only set while the node is unlocked. */
  #stopRecording: Record<PartKey, (() => NodeIdentifierSetChanges) | undefined> = {
    hasPart: undefined,
    isPartOf: undefined
  };

  #update(fn: () => void): NodeChanges {
    this.#unlock();

    let changes: NodeChanges;

    try {
      fn();
    } finally {
      changes = this.#lock();
    }

    this.#assertValid();

    return changes;
  }

  #lock(): NodeChanges {
    this.#isLocked = true;

    return { hasPart: this.#stopRecordingPart('hasPart'), isPartOf: this.#stopRecordingPart('isPartOf') };
  }

  #unlock(): void {
    if (!this.#isLocked) {
      throw new Error('Node is already being updated');
    }

    this.#isLocked = false;
    this.#changedCustomValues = undefined;

    // Userland can only modify part sets while they are being recorded.
    for (const key of PART_KEYS) {
      const set = this.#parts[key];

      set && this.#startRecordingPart(key, set);
    }
  }

  #startRecordingPart(key: PartKey, set: NodeIdentifierSet): void {
    this.#stopRecording[key] = recordChanges(set);
  }

  #stopRecordingPart(key: PartKey): NodeIdentifierSetChanges {
    const stopRecording = this.#stopRecording[key];

    this.#stopRecording[key] = undefined;

    return stopRecording?.() ?? NO_CHANGES;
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

    const changedCustomValues = this.#changedCustomValues;

    if (changedCustomValues) {
      // Only check arrays which are still in use, arrays of deleted properties are irrelevant.
      for (const [key, { values }] of this.#customProperties) {
        if (changedCustomValues.has(values)) {
          for (let index = 0; index < values.length; index++) {
            if (!Object.hasOwn(values, index)) {
              throw new TypeError(`Custom property "${key}" must not contain holes`);
            }

            assertCustomPropertyValue(values[index]);
          }
        }
      }
    }
  }

  #hasOwnProperty(key: string | symbol): boolean {
    if (key === '@id') {
      return true;
    } else if (key === 'temporal') {
      return !!this.#temporal;
    } else if (SET_KEYS.has(key)) {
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

        if ('get' in descriptor || 'set' in descriptor) {
          throw new TypeError('Cannot define accessor on a custom property');
        }

        key === 'length' || !('value' in descriptor) || assertCustomPropertyValue(descriptor.value);
        this.#markCustomValuesChanged(values);

        return Reflect.defineProperty(target, key, descriptor);
      },
      deleteProperty: (target, key) => {
        this.#assertUnlocked();
        this.#markCustomValuesChanged(values);

        return Reflect.deleteProperty(target, key);
      },
      set: (target, key, value, receiver) => {
        if (receiver !== exposed) {
          return Reflect.set(target, key, value, receiver);
        }

        this.#assertUnlocked();
        key === 'length' || assertCustomPropertyValue(value);
        this.#markCustomValuesChanged(values);

        return Reflect.set(target, key, value);
      }
    });

    return { exposed, values };
  }

  /**
   * Array methods could leave holes temporarily (e.g. `splice()`), so holes are checked after the updater returned.
   *
   * Holes could be made by deleting an element, increasing `length`, or setting an element beyond the end.
   */
  #markCustomValuesChanged(values: CustomPropertyValue[]): void {
    (this.#changedCustomValues ??= new Set()).add(values);
  }

  /** Custom property arrays modified in-place while unlocked, they must be checked for holes before locking. */
  #changedCustomValues: Set<CustomPropertyValue[]> | undefined;

  /** Atomically sets or deletes the custom property, if validation failed, the node is not modified. */
  #setCustomProperty(key: string, value: unknown): void {
    this.#assertUnlocked();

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
      const property = this.#createCustomProperty();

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
      (key === 'identifier' ? (this.#identifier = this.#createIdentifierSet()) : this.#getOrCreatePart(key as PartKey))
    );
  }

  /** Returns `true` if the set-typed property should be reported as present. Required "@type" is always present. */
  #hasSet(key: SetKey): boolean {
    return key === '@type' || !!this.#getSet(key)?.size;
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

  #getOrCreatePart(key: PartKey): NodeIdentifierSet {
    let set = this.#parts[key];

    if (!set) {
      set = this.#parts[key] = createNodeIdentifierSet(undefined, identifier => {
        if (identifier === this.#atId || this.#identifier?.has(identifier)) {
          throw new Error(`"${key}" property must not contain "@id" or "identifier" of this node`);
        }
      });

      // Created by userland while unlocked, changes must be recorded. Created by graph (getOrCreatePartSet) while locked.
      this.#isLocked || this.#startRecordingPart(key, set);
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

const { getOrCreatePartSet, update } = internals;

export { getOrCreatePartSet, Node, update, type NodeChanges, type PartKey };
