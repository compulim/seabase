import { Symbol as UndoableSymbol, type UndoableArray, UndoableMap } from '@compulim/undoability';
import { is } from 'valibot';
import assertAtTypeValue from './assertion/immediate/assertAtTypeValue.ts';
import assertCustomPropertyKey from './assertion/immediate/assertCustomPropertyKey.ts';
import assertIdentifierValue from './assertion/immediate/assertIdentifierValue.ts';
import assertNodeIdentifierElement from './assertion/immediate/assertNodeIdentifierElement.ts';
import assertNotAtId from './assertion/immediate/assertNotAtId.ts';
import assertPartValue from './assertion/immediate/assertPartValue.ts';
import assertTemporalValue from './assertion/immediate/assertTemporalValue.ts';
import assertTypeElement from './assertion/immediate/assertTypeElement.ts';
import {
  createCustomPropertyArray,
  type CustomPropertyArray,
  type CustomPropertyValue
} from './createCustomPropertyArray.ts';
import {
  add as journaledSetAdd,
  checkpoint as journaledSetCheckpoint,
  create as journaledSetCreate,
  delete as journaledSetDelete,
  restore as journaledSetRestore,
  type JournaledSet,
  type JournaledSetHooks
} from './JournaledSet.ts';
import { type Node } from './Node.ts';
import { EMPTY_SET } from './noOp.ts';
import { nodeIdentifierSchema, type NodeIdentifier } from './schema/NodeIdentifier.ts';
import { toCustomPropertyValues } from './toCustomPropertyValues.ts';

/**
 * Saves (`UndoableSymbol.checkpoint`) or discards (`UndoableSymbol.restore`) all changes made to the node since the last
 * checkpoint or restore.
 */
type NodeCommitMode = typeof UndoableSymbol.checkpoint | typeof UndoableSymbol.restore;

/** Set-valued properties of identifiers, changes are notified to the owner, e.g. to maintain aliases and auto-inverse parts. */
type LinkPropertyKey = 'hasPart' | 'identifier' | 'isPartOf';

type PartPropertyKey = 'hasPart' | 'isPartOf';

/** Owner of the node (i.e. the graph), it decides when the node is writable and reacts to changes. */
type NodeOwner = {
  /** Called before every write to the node or its containers, throws if the node is not writable. */
  beforeWrite(node: NodeImpl): void;
  /** Called after an identifier is added to "hasPart", "identifier", or "isPartOf" of the node, not called by friends. */
  onAdd(node: NodeImpl, key: LinkPropertyKey, value: NodeIdentifier): void;
  /** Called after an identifier is removed from "hasPart", "identifier", or "isPartOf" of the node, not called by friends. */
  onDelete(node: NodeImpl, key: LinkPropertyKey, value: NodeIdentifier): void;
};

type SetPropertyInit<T> = {
  readonly assertValue: (value: unknown) => void;
  readonly beforeWrite: () => void;
  readonly onAdd?: ((value: T) => void) | undefined;
  readonly onDelete?: ((value: T) => void) | undefined;
};

const PRESENCE_HAS_PART = 1;
const PRESENCE_IDENTIFIER = 2;
const PRESENCE_IS_PART_OF = 4;

const PRESENCE_BITS = Object.freeze({
  hasPart: PRESENCE_HAS_PART,
  identifier: PRESENCE_IDENTIFIER,
  isPartOf: PRESENCE_IS_PART_OF
} as const satisfies Record<LinkPropertyKey, number>);

const STANDARD_PROPERTY_KEYS: ReadonlySet<string> = new Set([
  '@id',
  '@type',
  'hasPart',
  'identifier',
  'isPartOf',
  'temporal'
]);

/**
 * Set-valued property of a node, e.g. "@type", "hasPart", "identifier", and "isPartOf".
 *
 * Assigning the property replaces the set with a new one, so the set previously held by userland keeps its values,
 * e.g. switching values between 2 properties. Writes to detached sets are allowed but do not affect the node.
 *
 * It is also the hooks of all of its sets, changes are only notified if the set is attached to the node.
 */
class SetProperty<T> implements JournaledSetHooks<T> {
  constructor(init: SetPropertyInit<T>) {
    this.#init = init;
    this.current = this.#checkpointed = journaledSetCreate<T>(undefined, this);
  }

  /** The set attached to the node. */
  current: JournaledSet<T>;

  #init: SetPropertyInit<T>;
  /**
   * The set attached to the node at the last checkpoint or restore.
   *
   * When `replace()` is called, the whole JournaledSet is being replaced by a new one. This checkpoint saves it.
   */
  #checkpointed: JournaledSet<T>;

  assertValue = (value: unknown): void => this.#init.assertValue(value);

  beforeWrite = (): void => this.#init.beforeWrite();

  onAdd = (set: JournaledSet<T>, value: T): void => {
    set === this.current && this.#init.onAdd?.(value);
  };

  onDelete = (set: JournaledSet<T>, value: T): void => {
    set === this.current && this.#init.onDelete?.(value);
  };

  checkpoint(): void {
    journaledSetCheckpoint(this.current);

    this.#checkpointed = this.current;
  }

  /** Replaces the attached set with a new set of the values, values must be validated. Net changes are notified. */
  replace(values: ReadonlySet<T>): void {
    const previous = this.current;
    const next = journaledSetCreate<T>(values, this);
    const { onAdd, onDelete } = this.#init;

    this.current = next;

    if (onDelete) {
      for (const value of previous) {
        next.has(value) || onDelete(value);
      }
    }

    if (onAdd) {
      for (const value of next) {
        previous.has(value) || onAdd(value);
      }
    }
  }

  restore(): void {
    const checkpointed = this.#checkpointed;

    journaledSetRestore(checkpointed);

    this.current = checkpointed;
  }
}

/** Unwraps the proxy to the node instance, only answered by the "get" trap, it is not a property of the node. */
const TARGET = Symbol();

// Populated by the static block of `NodeImpl`, as traps need to access private members.
let proxyHandler: ProxyHandler<NodeImpl>;

/** Returns the node instance behind the proxy, so friend functions can reach private members. */
function unwrap(node: NodeImpl): NodeImpl {
  return (node as unknown as { [TARGET]: NodeImpl })[TARGET];
}

let _addPart: (node: NodeImpl, key: PartPropertyKey, identifier: NodeIdentifier) => boolean;
let _commit: (node: NodeImpl, mode: NodeCommitMode) => void;
let _deletePart: (node: NodeImpl, key: PartPropertyKey, identifier: NodeIdentifier) => boolean;
let _forEachReference: (node: NodeImpl, callback: (key: string, atId: NodeIdentifier) => void) => void;
let _housekeep: (node: NodeImpl) => void;
let _isDeleted: (node: NodeImpl) => boolean;
let _markDeleted: (node: NodeImpl) => void;

/**
 * Implementation of `Node`, a node of the graph. It is internal, userland only knows about the `Node` type.
 *
 * - The owner (i.e. the graph) decides when the node is writable, e.g. any time inside `edit()`, otherwise, it works
 *   like a frozen and sealed object, setters and containers throw on modifications
 * - All inputs are validated immediately (fail-fast), values are copied into containers owned by the node
 * - Changes to "hasPart", "identifier", and "isPartOf" are notified to the owner immediately
 * - Changes are saved or discarded via `commit()`
 * - Once deleted, any property access throws, until the deletion is discarded via `commit(node, UndoableSymbol.restore)`
 *
 * Standard properties:
 *
 * - `@id`, required, set at constructor, constant and not modifiable
 * - `@type`, required, works like `Set<string>`, empty when created, must contain at least 1 value (checked by owner)
 * - `hasPart`/`isPartOf`, optional, works like `Set<NodeIdentifier>`, must not contain `@id` or `identifier` of this node
 * - `identifier`, optional, works like `Set<NodeIdentifier>`, must not contain `@id`
 * - `temporal`, optional, ISO timestamp string, e.g. `"2000-01-02T03:04:05.678Z"`
 *
 * Other properties are custom properties (node is expando), their values must be array of `boolean`, `number`, `string`,
 * or node reference (blank node, e.g. `{ "@id": "_:person-1" }`). Node reference must not reference the node itself,
 * referenced nodes must exist by their "@id" (checked by owner).
 *
 * Optional properties are absent (`undefined`) when they are empty after `housekeep()`, userland should create them lazily:
 *
 * ```ts
 * node.hasPart ??= new Set();
 * node.hasPart.add('_:child');
 * ```
 */
class NodeImpl implements Node {
  constructor(id: NodeIdentifier, owner: NodeOwner) {
    if (!is(nodeIdentifierSchema, id)) {
      throw new TypeError('"@id" must be a node identifier');
    }

    this.#atId = id;
    this.#owner = owner;

    const beforeWrite = () => this.#beforeWrite();

    this.#atType = new SetProperty<string>({ assertValue: assertTypeElement, beforeWrite });
    this.#hasPart = this.#createLinkProperty('hasPart', beforeWrite);
    this.#identifier = this.#createLinkProperty('identifier', beforeWrite);
    this.#isPartOf = this.#createLinkProperty('isPartOf', beforeWrite);

    // Private fields are installed on the instance, not the proxy, as V8 installs private fields on a proxy very slowly.
    // Traps forward to the instance, so getters/setters are called with the instance as `this`.
    return (this.#proxy = new Proxy(this, proxyHandler));
  }

  /**
   * Always `undefined`, assumed "https://schema.org".
   *
   * Note: `declare` is needed for things handled by `Proxy` and not concretely exposed.
   */
  declare readonly '@context': undefined;
  [key: string]: unknown;

  #atId: NodeIdentifier;
  #atType: SetProperty<string>;
  /** Lazily created, as most nodes may not have custom properties. */
  #customProperties: UndoableMap<string, CustomPropertyArray> | undefined;
  #hasPart: SetProperty<NodeIdentifier>;
  #identifier: SetProperty<NodeIdentifier>;
  #isPartOf: SetProperty<NodeIdentifier>;
  #owner: NodeOwner;
  /** Bits of optional sets which are present, a set could be present and empty until `housekeep()`. */
  #presence = 0;
  #proxy: NodeImpl;
  #temporal: string | undefined;

  #checkpointedTemporal: string | undefined;
  #deleted = false;
  /** A new node is not checkpointed yet, discarding its changes means it was never created. */
  #checkpointedDeleted = true;
  /**
   * Arrays modified since the last checkpoint or restore, including those which are no longer attached.
   *
   * Lazily created and reused across sessions to reduce memory pressure, it is cleared on checkpoint or restore.
   */
  #dirtyCustomPropertyArrays: Set<UndoableArray<CustomPropertyValue>> | undefined;
  /**
   * Keys of custom properties modified since the last checkpoint or restore, empty ones are removed by `housekeep()`.
   *
   * Lazily created and reused across sessions to reduce memory pressure, it is cleared on checkpoint or restore.
   */
  #modifiedCustomKeys: Set<string> | undefined;

  static {
    _addPart = (node, key, identifier) => {
      node = unwrap(node);

      if (!journaledSetAdd(node.#getLinkSetProperty(key).current, identifier)) {
        return false;
      }

      node.#presence |= PRESENCE_BITS[key];

      return true;
    };

    _commit = (node, mode) =>
      mode === UndoableSymbol.checkpoint ? unwrap(node).#checkpoint() : unwrap(node).#restore();

    // Presence is not changed, userland could be holding the set, it becomes absent on `housekeep()` if empty.
    _deletePart = (node, key, identifier) =>
      journaledSetDelete(unwrap(node).#getLinkSetProperty(key).current, identifier);

    _forEachReference = (node, callback) => {
      const customProperties = unwrap(node).#customProperties;

      if (customProperties) {
        for (const [key, { array }] of customProperties) {
          for (const value of array) {
            typeof value === 'object' && callback(key, value['@id']);
          }
        }
      }
    };

    _housekeep = node => unwrap(node).#housekeep();

    _isDeleted = node => unwrap(node).#deleted;

    _markDeleted = node => {
      unwrap(node).#deleted = true;
    };

    proxyHandler = {
      defineProperty() {
        throw new TypeError('Cannot define property on a node, assign the property instead');
      },
      deleteProperty(target, key) {
        if (typeof key !== 'string') {
          throw new TypeError('Cannot delete symbol property of a node');
        }

        target.#assertNotDeleted();
        target.#delete(key);

        return true;
      },
      get(target, key) {
        if (key === TARGET) {
          return target;
        } else if (typeof key === 'string') {
          target.#assertNotDeleted();

          if (!STANDARD_PROPERTY_KEYS.has(key)) {
            const customProperty = target.#customProperties?.get(key);

            if (customProperty) {
              return customProperty.exposed;
            }
          }
        }

        // Getters are called with the instance as `this`, private members are not reachable via the proxy.
        return Reflect.get(target, key);
      },
      getOwnPropertyDescriptor(target, key) {
        if (typeof key !== 'string') {
          return undefined;
        }

        target.#assertNotDeleted();

        return target.#hasOwn(key)
          ? { configurable: true, enumerable: true, value: target.#get(key), writable: key !== '@id' }
          : undefined;
      },
      has(target, key) {
        if (typeof key === 'string') {
          target.#assertNotDeleted();

          if (STANDARD_PROPERTY_KEYS.has(key) || target.#hasOwn(key)) {
            return target.#hasOwn(key);
          }
        }

        return Reflect.has(target, key);
      },
      ownKeys(target) {
        target.#assertNotDeleted();

        return target.#ownKeys();
      },
      preventExtensions() {
        throw new TypeError('Cannot prevent extensions on a node');
      },
      set(target, key, value) {
        if (typeof key !== 'string') {
          throw new TypeError('Cannot set symbol property on a node');
        }

        target.#assertNotDeleted();
        target.#set(key, value);

        return true;
      },
      setPrototypeOf() {
        throw new TypeError('Cannot set prototype on a node');
      }
    };
  }

  // Setters accept any value and validate at runtime, they throw on invalid value.
  get '@id'(): NodeIdentifier {
    return this.#atId;
  }

  set '@id'(_value: unknown) {
    // Proxy will handle every getter/setter call. It cannot return falsy setter. Thus, error must be thrown here even there is no setter for "@id".
    throw new TypeError('"@id" of a node cannot be changed');
  }

  get '@type'(): Set<string> {
    return this.#atType.current;
  }

  set '@type'(value: unknown) {
    this.#beforeWrite();

    if (value === this.#atType.current) {
      return;
    }

    assertAtTypeValue(value);

    this.#atType.replace(value);
  }

  get hasPart(): Set<NodeIdentifier> | undefined {
    return this.#getLink('hasPart');
  }

  set hasPart(value: unknown) {
    this.#setLink('hasPart', value);
  }

  get identifier(): Set<NodeIdentifier> | undefined {
    return this.#getLink('identifier');
  }

  set identifier(value: unknown) {
    this.#setLink('identifier', value);
  }

  get isPartOf(): Set<NodeIdentifier> | undefined {
    return this.#getLink('isPartOf');
  }

  set isPartOf(value: unknown) {
    this.#setLink('isPartOf', value);
  }

  get temporal(): string | undefined {
    return this.#temporal;
  }

  set temporal(value: unknown) {
    this.#beforeWrite();

    assertTemporalValue(value);

    // String is immutable, it is safe to share.
    this.#temporal = value;
  }

  #assertNotDeleted(): void {
    if (this.#deleted) {
      throw new Error(`Node "${this.#atId}" has been deleted`);
    }
  }

  #beforeWrite(): void {
    this.#assertNotDeleted();
    this.#owner.beforeWrite(this.#proxy);
  }

  #createLinkProperty(key: LinkPropertyKey, beforeWrite: () => void): SetProperty<NodeIdentifier> {
    const atId = this.#atId;
    const bit = PRESENCE_BITS[key];

    return new SetProperty<NodeIdentifier>({
      assertValue: value => {
        assertNodeIdentifierElement(value);
        assertNotAtId(atId, key, value);
      },
      beforeWrite,
      onAdd: value => {
        // Userland could be holding an empty set which became absent, adding to it makes it present again.
        this.#presence |= bit;
        this.#owner.onAdd(this.#proxy, key, value);
      },
      onDelete: value => this.#owner.onDelete(this.#proxy, key, value)
    });
  }

  #getLinkSetProperty(key: LinkPropertyKey): SetProperty<NodeIdentifier> {
    return key === 'hasPart' ? this.#hasPart : key === 'isPartOf' ? this.#isPartOf : this.#identifier;
  }

  #getLink(key: LinkPropertyKey): Set<NodeIdentifier> | undefined {
    return this.#presence & PRESENCE_BITS[key] ? this.#getLinkSetProperty(key).current : undefined;
  }

  /** Attaches a new set of the values to an optional set property, or removes it if `undefined`. */
  #setLink(key: LinkPropertyKey, value: unknown): void {
    this.#beforeWrite();

    const property = this.#getLinkSetProperty(key);
    const bit = PRESENCE_BITS[key];

    if (typeof value === 'undefined') {
      // Replaced instead of cleared, userland may still hold the set.
      this.#presence & bit && property.replace(EMPTY_SET);
      this.#presence &= ~bit;
    } else if (value !== property.current) {
      if (key === 'identifier') {
        assertIdentifierValue(this.#atId, value);
      } else {
        assertPartValue(this.#atId, key, value);
      }

      // Present before replacing, so the owner sees the set when notified.
      this.#presence |= bit;

      // The set is replaced instead of modified in-place, userland may still hold the set, e.g. switching values between 2 properties.
      property.replace(value);
    } else {
      this.#presence |= bit;
    }
  }

  /** Removes a standard or custom property. */
  #delete(key: string): void {
    STANDARD_PROPERTY_KEYS.has(key) ? (this[key] = undefined) : this.#setCustomProperty(key, undefined);
  }

  /** Gets a standard or custom property. */
  #get(key: string): unknown {
    return STANDARD_PROPERTY_KEYS.has(key) ? this[key] : this.#customProperties?.get(key)?.exposed;
  }

  #hasOwn(key: string): boolean {
    switch (key) {
      case '@id':
      case '@type':
        return true;

      case 'hasPart':
      case 'identifier':
      case 'isPartOf':
        return !!(this.#presence & PRESENCE_BITS[key]);

      case 'temporal':
        return !!this.#temporal;

      default:
        return !!this.#customProperties?.has(key);
    }
  }

  #ownKeys(): string[] {
    const keys = ['@id', '@type'];
    const presence = this.#presence;

    presence & PRESENCE_IDENTIFIER && keys.push('identifier');
    presence & PRESENCE_HAS_PART && keys.push('hasPart');
    presence & PRESENCE_IS_PART_OF && keys.push('isPartOf');
    this.#temporal && keys.push('temporal');

    if (this.#customProperties) {
      for (const key of this.#customProperties.keys()) {
        keys.push(key);
      }
    }

    return keys;
  }

  /** Sets a standard property via its setter, or a custom property. */
  #set(key: string, value: unknown): void {
    STANDARD_PROPERTY_KEYS.has(key) ? (this[key] = value) : this.#setCustomProperty(key, value);
  }

  #createCustomProperty(key: string, values: readonly CustomPropertyValue[]): CustomPropertyArray {
    const customPropertyArray = createCustomPropertyArray(this.#atId, key, values, () => {
      this.#beforeWrite();

      (this.#dirtyCustomPropertyArrays ??= new Set()).add(customPropertyArray.array);
      (this.#modifiedCustomKeys ??= new Set()).add(key);
    });

    return customPropertyArray;
  }

  #setCustomProperty(key: string, value: unknown): void {
    this.#beforeWrite();

    if (typeof value === 'undefined') {
      // Unsupported properties never exist, nothing to remove, e.g. `{ "@context": undefined }`.
      this.#customProperties?.delete(key) && (this.#modifiedCustomKeys ??= new Set()).add(key);

      return;
    }

    assertCustomPropertyKey(key);

    if (value === this.#customProperties?.get(key)?.exposed) {
      return;
    }

    // Elements are read once and validated, the copy is written.
    const values = toCustomPropertyValues(this.#atId, key, value);

    (this.#modifiedCustomKeys ??= new Set()).add(key);

    // Always replace with a new array instead of overwriting the existing one in place.
    // Userland may still hold the existing array, e.g. switching values between 2 properties.
    (this.#customProperties ??= new UndoableMap()).set(key, this.#createCustomProperty(key, values));
  }

  /**
   * Removes holes and `undefined` from modified custom properties, then removes empty ones, so they become absent.
   * Empty sets become absent.
   *
   * Only arrays attached to the node are compacted, detached arrays are left as-is. Arrays known to be dense are skipped.
   */
  #housekeep(): void {
    const customProperties = this.#customProperties;
    const modifiedCustomKeys = this.#modifiedCustomKeys;

    if (customProperties && modifiedCustomKeys?.size) {
      for (const key of modifiedCustomKeys) {
        const customProperty = customProperties.get(key);

        if (customProperty) {
          customProperty.compact();
          customProperty.array.length === 0 && customProperties.delete(key);
        }
      }
    }

    this.#updatePresence();
  }

  /** Empty sets are absent. */
  #updatePresence(): void {
    this.#presence =
      (this.#hasPart.current.size && PRESENCE_HAS_PART) |
      (this.#identifier.current.size && PRESENCE_IDENTIFIER) |
      (this.#isPartOf.current.size && PRESENCE_IS_PART_OF);
  }

  #checkpoint(): void {
    this.#atType.checkpoint();
    this.#hasPart.checkpoint();
    this.#identifier.checkpoint();
    this.#isPartOf.checkpoint();

    this.#customProperties?.[UndoableSymbol.checkpoint]();

    const dirtyArrays = this.#dirtyCustomPropertyArrays;

    if (dirtyArrays?.size) {
      for (const array of dirtyArrays) {
        array[UndoableSymbol.checkpoint]();
      }

      dirtyArrays.clear();
    }

    this.#modifiedCustomKeys?.clear();
    this.#checkpointedDeleted = this.#deleted;
    this.#checkpointedTemporal = this.#temporal;
  }

  #restore(): void {
    this.#atType.restore();
    this.#hasPart.restore();
    this.#identifier.restore();
    this.#isPartOf.restore();

    this.#customProperties?.[UndoableSymbol.restore]();

    const dirtyArrays = this.#dirtyCustomPropertyArrays;

    if (dirtyArrays?.size) {
      for (const array of dirtyArrays) {
        array[UndoableSymbol.restore]();
      }

      dirtyArrays.clear();
    }

    this.#modifiedCustomKeys?.clear();
    this.#updatePresence();
    this.#deleted = this.#checkpointedDeleted;
    this.#temporal = this.#checkpointedTemporal;
  }
}

/**
 * Adds an identifier to "hasPart" or "isPartOf" of the node, bypassing permission check and the owner, e.g. auto-inverse.
 *
 * Returns `true` if it was added.
 */
function addPart(node: NodeImpl, key: PartPropertyKey, identifier: NodeIdentifier): boolean {
  return _addPart(node, key, identifier);
}

/** Saves (`UndoableSymbol.checkpoint`) or discards (`UndoableSymbol.restore`) all changes made to the node, including deletion. */
function commit(node: NodeImpl, mode: NodeCommitMode): void {
  _commit(node, mode);
}

/**
 * Deletes an identifier from "hasPart" or "isPartOf" of the node, bypassing permission check and the owner, e.g.
 * auto-inverse.
 *
 * Returns `true` if it was deleted.
 */
function deletePart(node: NodeImpl, key: PartPropertyKey, identifier: NodeIdentifier): boolean {
  return _deletePart(node, key, identifier);
}

/**
 * Calls the callback with the key of custom property and "@id" of the referenced node, for every node reference (blank
 * node) in custom properties of the node, bypassing permission check, e.g. to assert referenced nodes exist.
 *
 * Holes are skipped. The same reference could be called multiple times, e.g. referenced by multiple custom properties.
 */
function forEachReference(node: NodeImpl, callback: (key: string, atId: NodeIdentifier) => void): void {
  _forEachReference(node, callback);
}

/**
 * Tidies up the node after modifications, e.g. at the end of `edit()`, before running assertions.
 *
 * - Custom property arrays are compacted (holes and `undefined` removed), empty ones are removed
 * - Empty sets become absent
 */
function housekeep(node: NodeImpl): void {
  _housekeep(node);
}

/** Returns `true` if the node is marked as deleted, its properties cannot be accessed. */
function isDeleted(node: NodeImpl): boolean {
  return _isDeleted(node);
}

/** Marks the node as deleted, any property access will throw, until it is restored via `commit(node, UndoableSymbol.restore)`. */
function markDeleted(node: NodeImpl): void {
  _markDeleted(node);
}

export {
  addPart,
  commit,
  deletePart,
  forEachReference,
  housekeep,
  isDeleted,
  markDeleted,
  NodeImpl,
  type CustomPropertyValue,
  type LinkPropertyKey,
  type NodeCommitMode,
  type NodeOwner,
  type PartPropertyKey
};
