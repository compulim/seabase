import {
  createUndoableArray,
  createUndoableMap,
  Symbol as UndoableSymbol,
  type UndoableArray,
  type UndoableMap
} from '@compulim/undoability';
import { is } from 'valibot';
import assertAtTypeValue from './assertion/immediate/assertAtTypeValue.ts';
import assertCustomPropertyKey from './assertion/immediate/assertCustomPropertyKey.ts';
import assertCustomPropertyValue from './assertion/immediate/assertCustomPropertyValue.ts';
import assertIdentifierValue from './assertion/immediate/assertIdentifierValue.ts';
import assertNodeIdentifierElement from './assertion/immediate/assertNodeIdentifierElement.ts';
import assertPartValue from './assertion/immediate/assertPartValue.ts';
import assertTemporalValue from './assertion/immediate/assertTemporalValue.ts';
import assertTypeElement from './assertion/immediate/assertTypeElement.ts';
import {
  add as addToSet,
  checkpoint as checkpointSet,
  create as createSet,
  delete as deleteFromSet,
  journal as journalSet,
  restore as restoreSet,
  type JournaledSet,
  type JournaledSetChanges
} from './JournaledSet.ts';
import { type Node } from './Node.ts';
import { EMPTY_SET } from './noOp.ts';
import { nodeIdentifierSchema, type NodeIdentifier } from './schema/NodeIdentifier.ts';

type CustomPropertyValue = boolean | number | string;

/** Saves (`"checkpoint"`) or discards (`"restore"`) all changes made to the node since the last checkpoint or restore. */
type NodeCommit = (mode: 'checkpoint' | 'restore') => void;

type PartKey = 'hasPart' | 'isPartOf';

type NodeUpdateResult = {
  /** Changes made during the update, used by the graph to maintain aliases and auto-inverse parts, and to run assertions. */
  readonly changes: {
    /**
     * Keys of custom properties modified since the last checkpoint or restore, including removed ones.
     *
     * The set is live and owned by the node, it is cleared on checkpoint or restore.
     */
    readonly customKeys: ReadonlySet<string>;
    /** Net changes made to the set during the update. */
    readonly hasPart: JournaledSetChanges<NodeIdentifier>;
    readonly identifier: JournaledSetChanges<NodeIdentifier>;
    readonly isPartOf: JournaledSetChanges<NodeIdentifier>;
  };
  /** Stable per node, the same function is returned on every update. */
  readonly commit: NodeCommit;
};

type CustomProperty = {
  /** Internal undoable array. */
  readonly array: UndoableArray<CustomPropertyValue>;
  /** Exposed to userland, writes are only allowed inside `update()`. */
  readonly exposed: CustomPropertyValue[];
};

const PRESENCE_HAS_PART = 1;
const PRESENCE_IDENTIFIER = 2;
const PRESENCE_IS_PART_OF = 4;

const STANDARD_KEYS: ReadonlySet<string> = new Set(['@id', '@type', 'hasPart', 'identifier', 'isPartOf', 'temporal']);

const EMPTY_CUSTOM_KEYS: ReadonlySet<string> = EMPTY_SET;

const NO_SET_CHANGES: JournaledSetChanges<never> = Object.freeze({ added: EMPTY_SET, removed: EMPTY_SET });

/**
 * Set-valued property of a node, e.g. "@type", "hasPart", "identifier", and "isPartOf".
 *
 * Assigning the property replaces the set with a new one, so the set previously held by userland keeps its values,
 * e.g. switching values between 2 properties.
 */
class SetProperty<T> {
  constructor(assertValue: (value: unknown) => void) {
    this.#assertValue = assertValue;
    this.current = this.#checkpointed = createSet<T>(undefined, assertValue);
  }

  /** The set attached to the node. */
  current: JournaledSet<T>;

  #assertValue: (value: unknown) => void;

  /** The set attached to the node at the last checkpoint or restore. */
  #checkpointed: JournaledSet<T>;

  /** The set attached to the node when journaling started. */
  #base: JournaledSet<T> | undefined;
  /** Values of the base set when journaling started, only populated after the set is replaced. */
  #baseValues: Set<T> | undefined;
  #stopJournalingBase: (() => JournaledSetChanges<T>) | undefined;
  /** Stops journaling of sets created during the journaling, reused across sessions to reduce memory pressure. */
  #stopJournalingReplacements: (() => unknown)[] | undefined;

  checkpoint(): void {
    checkpointSet(this.current);

    this.#checkpointed = this.current;
  }

  /** Replaces the attached set with a new set of the values, values must be validated. Must be called while journaling. */
  replace(values: Iterable<T>): void {
    const base = this.#base;

    if (!base) {
      throw new Error('Set can only be replaced while its changes are being journaled');
    }

    if (!this.#baseValues) {
      // Rebuild values of the base set when journaling started, then resume journaling, so the detached set remain writable.
      const { added, removed } = this.#stopJournalingBase?.() ?? NO_SET_CHANGES;
      const baseValues = new Set(base);

      for (const value of added) {
        baseValues.delete(value);
      }

      for (const value of removed) {
        baseValues.add(value);
      }

      this.#baseValues = baseValues;
      this.#stopJournalingBase = journalSet(base);
    }

    const next = createSet<T>(values, this.#assertValue);

    (this.#stopJournalingReplacements ??= []).push(journalSet(next));

    this.current = next;
  }

  restore(): void {
    const checkpointed = this.#checkpointed;

    restoreSet(checkpointed);

    this.current = checkpointed;
  }

  /**
   * Starts journaling changes, sets can only be modified or replaced by userland while journaling.
   *
   * Returns a function to stop journaling, which returns net changes between the set when journaling started and the current set.
   */
  journal(): () => JournaledSetChanges<T> {
    if (this.#base) {
      throw new Error('Changes are already being journaled');
    }

    this.#base = this.current;
    this.#baseValues = undefined;
    this.#stopJournalingBase = journalSet(this.current);

    let stopped = false;

    return () => {
      if (stopped) {
        throw new Error('Journaling has already been stopped');
      }

      stopped = true;

      const baseChanges = this.#stopJournalingBase?.() ?? NO_SET_CHANGES;
      const baseValues = this.#baseValues;
      const stopJournalingReplacements = this.#stopJournalingReplacements;

      this.#base = this.#baseValues = this.#stopJournalingBase = undefined;

      if (stopJournalingReplacements?.length) {
        for (const stopJournaling of stopJournalingReplacements) {
          stopJournaling();
        }

        stopJournalingReplacements.length = 0;
      }

      if (!baseValues) {
        return baseChanges;
      }

      let added: Set<T> | undefined;
      let removed: Set<T> | undefined;

      for (const value of this.current) {
        baseValues.has(value) || (added ??= new Set()).add(value);
      }

      for (const value of baseValues) {
        this.current.has(value) || (removed ??= new Set()).add(value);
      }

      return added || removed ? { added: added ?? EMPTY_SET, removed: removed ?? EMPTY_SET } : NO_SET_CHANGES;
    };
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

let _addPart: (node: NodeImpl, key: PartKey, identifier: NodeIdentifier) => boolean;
let _assign: (node: NodeImpl, init: object, beforeWrite: (() => void) | undefined) => void;
let _deletePart: (node: NodeImpl, key: PartKey, identifier: NodeIdentifier) => boolean;
let _update: (node: NodeImpl, updater: () => void) => NodeUpdateResult;

/**
 * Implementation of `Node`, a node of the graph. It is internal, userland only knows about the `Node` type.
 *
 * - Outside of `update()`, the node works like a frozen and sealed object, setters and containers throw on modifications
 * - Inside of `update()`, properties can be modified in-place via containers, or bulk-edited via setters
 * - All inputs are validated, values are copied into containers owned by the node
 * - Changes are saved or discarded via the commit function returned by `update()`
 *
 * Standard properties:
 *
 * - `@id`, required, set at constructor, constant and not modifiable
 * - `@type`, required, works like `Set<string>`, no default value, must contain at least 1 value
 * - `hasPart`/`isPartOf`, optional, works like `Set<NodeIdentifier>`, must not contain `@id` or `identifier` of this node
 * - `identifier`, optional, works like `Set<NodeIdentifier>`, must not contain `@id`
 * - `temporal`, optional, ISO timestamp string, e.g. `"2000-01-02T03:04:05.678Z"`
 *
 * Other properties are custom properties (node is expando), their values must be array of `boolean`, `number`, or `string`.
 *
 * Optional properties are absent (`undefined`) when they are empty, userland should create them lazily:
 *
 * ```ts
 * node.hasPart ??= new Set();
 * node.hasPart.add('_:child');
 * ```
 */
class NodeImpl implements Node {
  constructor(id: NodeIdentifier) {
    if (!is(nodeIdentifierSchema, id)) {
      throw new TypeError('"@id" must be a node identifier');
    }

    this.#atId = id;

    // Private fields are installed on the instance, not the proxy, as V8 installs private fields on a proxy very slowly.
    // Traps forward to the instance, so getters/setters are called with the instance as `this`.
    return new Proxy(this, proxyHandler);
  }

  /**
   * Always `undefined`, assumed "https://schema.org".
   *
   * Note: `declare` is needed for things handled by `Proxy` and not concretely exposed.
   */
  declare readonly '@context': undefined;
  [key: string]: unknown;

  #atId: NodeIdentifier;
  #atType = new SetProperty<string>(assertTypeElement);
  /** Lazily created, as most nodes may not have custom properties. */
  #customProperties: UndoableMap<string, CustomProperty> | undefined;
  #hasPart = new SetProperty<NodeIdentifier>(assertNodeIdentifierElement);
  #identifier = new SetProperty<NodeIdentifier>(assertNodeIdentifierElement);
  #isPartOf = new SetProperty<NodeIdentifier>(assertNodeIdentifierElement);
  /** Bits of optional sets which are present, a set could be present and empty during `update()`. */
  #presence = 0;
  #temporal: string | undefined;

  #checkpointTemporal: string | undefined;
  #commit: NodeCommit | undefined;
  /**
   * Arrays modified since the last checkpoint or restore, including those which are no longer attached.
   *
   * Lazily created and reused across sessions to reduce memory pressure, it is cleared on checkpoint or restore.
   */
  #dirtyArrays: Set<UndoableArray<CustomPropertyValue>> | undefined;

  #isUpdating = false;
  /**
   * Keys of custom properties modified since the last checkpoint or restore, they are validated by assertions.
   *
   * Lazily created and reused across sessions to reduce memory pressure, it is cleared on checkpoint or restore.
   */
  #modifiedCustomKeys: Set<string> | undefined;

  static {
    _addPart = (node, key, identifier) => {
      node = unwrap(node);

      if (!addToSet((key === 'hasPart' ? node.#hasPart : node.#isPartOf).current, identifier)) {
        return false;
      }

      node.#presence |= key === 'hasPart' ? PRESENCE_HAS_PART : PRESENCE_IS_PART_OF;

      return true;
    };

    _assign = (node, init, beforeWrite) => unwrap(node).#assign(init, beforeWrite);

    _deletePart = (node, key, identifier) => {
      node = unwrap(node);

      const partSet = (key === 'hasPart' ? node.#hasPart : node.#isPartOf).current;

      if (!deleteFromSet(partSet, identifier)) {
        return false;
      }

      partSet.size || (node.#presence &= ~(key === 'hasPart' ? PRESENCE_HAS_PART : PRESENCE_IS_PART_OF));

      return true;
    };

    _update = (node, updater) => unwrap(node).#update(updater);

    proxyHandler = {
      defineProperty() {
        throw new TypeError('Cannot define property on a node, assign the property instead');
      },
      deleteProperty(target, key) {
        if (typeof key !== 'string') {
          throw new TypeError('Cannot delete symbol property of a node');
        }

        target.#delete(key);

        return true;
      },
      get(target, key) {
        if (key === TARGET) {
          return target;
        } else if (typeof key === 'string' && !STANDARD_KEYS.has(key)) {
          const customProperty = target.#customProperties?.get(key);

          if (customProperty) {
            return customProperty.exposed;
          }
        }

        // Getters are called with the instance as `this`, private members are not reachable via the proxy.
        return Reflect.get(target, key);
      },
      getOwnPropertyDescriptor(target, key) {
        return typeof key === 'string' && target.#hasOwn(key)
          ? { configurable: true, enumerable: true, value: target.#get(key), writable: key !== '@id' }
          : undefined;
      },
      has(target, key) {
        if (typeof key === 'string' && (STANDARD_KEYS.has(key) || target.#hasOwn(key))) {
          return target.#hasOwn(key);
        }

        return Reflect.has(target, key);
      },
      ownKeys(target) {
        return target.#ownKeys();
      },
      preventExtensions() {
        throw new TypeError('Cannot prevent extensions on a node');
      },
      set(target, key, value) {
        if (typeof key !== 'string') {
          throw new TypeError('Cannot set symbol property on a node');
        }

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
    this.#assertUpdating();

    if (value === this.#atType.current) {
      return;
    }

    assertAtTypeValue(value);

    this.#atType.replace(value);
  }

  get hasPart(): Set<NodeIdentifier> | undefined {
    return this.#presence & PRESENCE_HAS_PART ? this.#hasPart.current : undefined;
  }

  set hasPart(value: unknown) {
    this.#setPartSet('hasPart', value);
  }

  get identifier(): Set<NodeIdentifier> | undefined {
    return this.#presence & PRESENCE_IDENTIFIER ? this.#identifier.current : undefined;
  }

  set identifier(value: unknown) {
    this.#assertUpdating();

    typeof value === 'undefined' || value === this.#identifier.current || assertIdentifierValue(this.#atId, value);

    this.#replaceSet(this.#identifier, PRESENCE_IDENTIFIER, value);
  }

  get isPartOf(): Set<NodeIdentifier> | undefined {
    return this.#presence & PRESENCE_IS_PART_OF ? this.#isPartOf.current : undefined;
  }

  set isPartOf(value: unknown) {
    this.#setPartSet('isPartOf', value);
  }

  get temporal(): string | undefined {
    return this.#temporal;
  }

  set temporal(value: unknown) {
    this.#assertUpdating();

    assertTemporalValue(value);

    // String is immutable, it is safe to share.
    this.#temporal = value;
  }

  #assertUpdating(): void {
    if (!this.#isUpdating) {
      throw new Error('Node can only be modified inside the updater');
    }
  }

  /**
   * Makes the node the same as the passing object in one shot, properties not in the object are removed.
   *
   * Every value is validated before `beforeWrite()` is called and anything is written, if anything throws, the node is unchanged.
   */
  #assign(init: object, beforeWrite: (() => void) | undefined): void {
    this.#assertUpdating();

    const atId = this.#atId;
    let atType: unknown;
    let customEntries: [string, unknown][] | undefined;
    let hasPart: unknown;
    let identifier: unknown;
    let isPartOf: unknown;
    let temporal: unknown;

    // Every value is read once, getters could return a different value on next read.
    for (const [key, value] of Object.entries(init)) {
      switch (key) {
        case '@id':
          break;

        case '@type':
          atType = value;
          break;

        case 'hasPart':
          hasPart = value;
          break;

        case 'identifier':
          identifier = value;
          break;

        case 'isPartOf':
          isPartOf = value;
          break;

        case 'temporal':
          temporal = value;
          break;

        default:
          (customEntries ??= []).push([key, value]);
      }
    }

    // Containers already attached to the node are skipped, they could be modified in-place and are checked by assertions.
    atType === this.#atType.current || assertAtTypeValue(atType);
    typeof hasPart === 'undefined' || hasPart === this.#hasPart.current || assertPartValue(atId, 'hasPart', hasPart);
    typeof identifier === 'undefined' ||
      identifier === this.#identifier.current ||
      assertIdentifierValue(atId, identifier);
    typeof isPartOf === 'undefined' ||
      isPartOf === this.#isPartOf.current ||
      assertPartValue(atId, 'isPartOf', isPartOf);
    assertTemporalValue(temporal);

    if (customEntries) {
      for (const [key, value] of customEntries) {
        if (typeof value !== 'undefined') {
          assertCustomPropertyKey(key);
          value === this.#customProperties?.get(key)?.exposed || assertCustomPropertyValue(key, value);
        }
      }
    }

    beforeWrite?.();

    // Everything is validated, nothing below throws.
    atType === this.#atType.current || this.#atType.replace(atType as ReadonlySet<string>);
    this.#replaceSet(this.#hasPart, PRESENCE_HAS_PART, hasPart);
    this.#replaceSet(this.#identifier, PRESENCE_IDENTIFIER, identifier);
    this.#replaceSet(this.#isPartOf, PRESENCE_IS_PART_OF, isPartOf);
    this.#temporal = temporal as string | undefined;

    const customProperties = this.#customProperties;

    if (customProperties?.size) {
      const keys = new Set<string>();

      if (customEntries) {
        for (const [key, value] of customEntries) {
          typeof value === 'undefined' || keys.add(key);
        }
      }

      for (const key of Array.from(customProperties.keys())) {
        keys.has(key) || this.#writeCustomProperty(key, undefined);
      }
    }

    if (customEntries) {
      for (const [key, value] of customEntries) {
        typeof value === 'undefined' ||
          value === this.#customProperties?.get(key)?.exposed ||
          this.#writeCustomProperty(key, value as readonly CustomPropertyValue[]);
      }
    }
  }

  /** Removes a standard or custom property. */
  #delete(key: string): void {
    STANDARD_KEYS.has(key) ? (this[key] = undefined) : this.#setCustomProperty(key, undefined);
  }

  /** Gets a standard or custom property. */
  #get(key: string): unknown {
    return STANDARD_KEYS.has(key) ? this[key] : this.#customProperties?.get(key)?.exposed;
  }

  #hasOwn(key: string): boolean {
    switch (key) {
      case '@id':
      case '@type':
        return true;

      case 'hasPart':
        return !!(this.#presence & PRESENCE_HAS_PART);

      case 'identifier':
        return !!(this.#presence & PRESENCE_IDENTIFIER);

      case 'isPartOf':
        return !!(this.#presence & PRESENCE_IS_PART_OF);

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

  /** Attaches a new set of the values to an optional set property, or removes it if `undefined`, values must be validated. */
  #replaceSet(property: SetProperty<NodeIdentifier>, bit: number, value: unknown): void {
    if (typeof value === 'undefined') {
      // Replaced instead of cleared, userland may still hold the set.
      this.#presence & bit && property.replace(EMPTY_SET);
      this.#presence &= ~bit;
    } else {
      // The set is replaced instead of modified in-place, userland may still hold the set, e.g. switching values between 2 properties.
      value === property.current || property.replace(value as ReadonlySet<NodeIdentifier>);
      this.#presence |= bit;
    }
  }

  /** Sets a standard property via its setter, or a custom property. */
  #set(key: string, value: unknown): void {
    STANDARD_KEYS.has(key) ? (this[key] = value) : this.#setCustomProperty(key, value);
  }

  #setPartSet(key: PartKey, value: unknown): void {
    this.#assertUpdating();

    const partSet = key === 'hasPart' ? this.#hasPart : this.#isPartOf;

    typeof value === 'undefined' || value === partSet.current || assertPartValue(this.#atId, key, value);

    this.#replaceSet(partSet, key === 'hasPart' ? PRESENCE_HAS_PART : PRESENCE_IS_PART_OF, value);
  }

  #createCustomProperty(key: string, values: readonly CustomPropertyValue[]): CustomProperty {
    const array = createUndoableArray<CustomPropertyValue>(values);

    const assertWritable = (): void => {
      this.#assertUpdating();

      (this.#dirtyArrays ??= new Set()).add(array);
      (this.#modifiedCustomKeys ??= new Set()).add(key);
    };

    // Reads are forwarded as-is, writes are only allowed inside update().
    const exposed: CustomPropertyValue[] = new Proxy(array, {
      defineProperty(target, property, descriptor) {
        assertWritable();

        return Reflect.defineProperty(target, property, descriptor);
      },
      deleteProperty(target, property) {
        assertWritable();

        return Reflect.deleteProperty(target, property);
      },
      preventExtensions() {
        throw new TypeError('Cannot prevent extensions on a property of a node');
      },
      set(target, property, value, receiver) {
        assertWritable();

        return Reflect.set(target, property, value, receiver === exposed ? target : receiver);
      },
      setPrototypeOf() {
        throw new TypeError('Cannot set prototype on a property of a node');
      }
    });

    return { array, exposed };
  }

  #setCustomProperty(key: string, value: unknown): void {
    this.#assertUpdating();

    if (typeof value !== 'undefined') {
      assertCustomPropertyKey(key);

      if (value === this.#customProperties?.get(key)?.exposed) {
        return;
      }

      assertCustomPropertyValue(key, value);
    }

    this.#writeCustomProperty(key, value);
  }

  /** Attaches a new array of the values to a custom property, or removes it if `undefined`, values must be validated. */
  #writeCustomProperty(key: string, value: readonly CustomPropertyValue[] | undefined): void {
    if (typeof value === 'undefined') {
      // Unsupported properties never exist, nothing to remove, e.g. `{ "@context": undefined }`.
      this.#customProperties?.delete(key) && (this.#modifiedCustomKeys ??= new Set()).add(key);
    } else {
      (this.#modifiedCustomKeys ??= new Set()).add(key);

      // Always replace with a new array instead of overwriting the existing one in place.
      // Userland may still hold the existing array, e.g. switching values between 2 properties.
      (this.#customProperties ??= createUndoableMap()).set(key, this.#createCustomProperty(key, value));
    }
  }

  #update(updater: () => void): NodeUpdateResult {
    if (this.#isUpdating) {
      throw new Error('Cannot call update() in another update()');
    }

    // Sets are writable by userland only while they are being journaled.
    const stopJournalingAtType = this.#atType.journal();
    const stopJournalingHasPart = this.#hasPart.journal();
    const stopJournalingIdentifier = this.#identifier.journal();
    const stopJournalingIsPartOf = this.#isPartOf.journal();

    let changes: NodeUpdateResult['changes'];

    this.#isUpdating = true;

    // Changes are kept even if the updater throws, the caller decides whether to restore them via the commit function.
    // Assertions are not run here, they are run by the graph after the update.
    try {
      updater();
    } finally {
      // Absent sets must be empty, e.g. a set emptied by userland then removed.
      this.#presence & PRESENCE_HAS_PART || this.#hasPart.current.clear();
      this.#presence & PRESENCE_IDENTIFIER || this.#identifier.current.clear();
      this.#presence & PRESENCE_IS_PART_OF || this.#isPartOf.current.clear();

      this.#isUpdating = false;

      stopJournalingAtType();

      changes = {
        customKeys: this.#modifiedCustomKeys ?? EMPTY_CUSTOM_KEYS,
        hasPart: stopJournalingHasPart(),
        identifier: stopJournalingIdentifier(),
        isPartOf: stopJournalingIsPartOf()
      };

      this.#housekeepEmptyCustomProperties();
      this.#updatePresence();
    }

    return {
      changes,
      commit: (this.#commit ??= mode => (mode === 'checkpoint' ? this.#checkpoint() : this.#restore()))
    };
  }

  /** Removes empty custom properties and sets after `update()`, so they become absent. */
  #housekeepEmptyCustomProperties(): void {
    const customProperties = this.#customProperties;
    const modifiedCustomKeys = this.#modifiedCustomKeys;

    if (customProperties && modifiedCustomKeys?.size) {
      for (const key of modifiedCustomKeys) {
        customProperties.get(key)?.array.length === 0 && customProperties.delete(key);
      }
    }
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

    const dirtyArrays = this.#dirtyArrays;

    if (dirtyArrays?.size) {
      for (const array of dirtyArrays) {
        array[UndoableSymbol.checkpoint]();
      }

      dirtyArrays.clear();
    }

    this.#modifiedCustomKeys?.clear();
    this.#checkpointTemporal = this.#temporal;
  }

  #restore(): void {
    this.#atType.restore();
    this.#hasPart.restore();
    this.#identifier.restore();
    this.#isPartOf.restore();

    this.#customProperties?.[UndoableSymbol.restore]();

    const dirtyArrays = this.#dirtyArrays;

    if (dirtyArrays?.size) {
      for (const array of dirtyArrays) {
        array[UndoableSymbol.restore]();
      }

      dirtyArrays.clear();
    }

    this.#modifiedCustomKeys?.clear();
    this.#updatePresence();
    this.#temporal = this.#checkpointTemporal;
  }
}

/** Adds an identifier to "hasPart" or "isPartOf" of the node, bypassing `update()`, returns `true` if it was added. */
function addPart(node: NodeImpl, key: PartKey, identifier: NodeIdentifier): boolean {
  return _addPart(node, key, identifier);
}

/**
 * Makes the node the same as the passing object in one shot, properties not in the object are removed.
 *
 * Every value is validated first, then `beforeWrite()` is called, e.g. to check the passing object against the graph,
 * then values are written. If anything throws, nothing is written and the node is unchanged.
 *
 * Must be called inside `update()`. "@id" is skipped as it cannot be changed.
 */
function assign(node: NodeImpl, init: object, beforeWrite?: () => void): void {
  _assign(node, init, beforeWrite);
}

/** Deletes an identifier from "hasPart" or "isPartOf" of the node, bypassing `update()`, returns `true` if it was deleted. */
function deletePart(node: NodeImpl, key: PartKey, identifier: NodeIdentifier): boolean {
  return _deletePart(node, key, identifier);
}

/**
 * Unlocks the node and calls the updater, throws if nested.
 *
 * Changes are kept even if the updater throws, and the node is not validated after the update, assertions are run by
 * the caller. Changes are journaled, the caller could restore the node to the last checkpoint via the commit function,
 * which is stable per node and could be obtained earlier.
 */
function update(node: NodeImpl, updater: () => void): NodeUpdateResult {
  return _update(node, updater);
}

export {
  addPart,
  assign,
  deletePart,
  NodeImpl,
  update,
  type CustomPropertyValue,
  type NodeCommit,
  type NodeUpdateResult,
  type PartKey
};
