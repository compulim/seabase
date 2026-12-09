import {
  createUndoableArray,
  createUndoableMap,
  Symbol as UndoableSymbol,
  type UndoableArray,
  type UndoableMap
} from '@compulim/undoability';
import { array, boolean, is, isoTimestamp, number, pipe, set, string, union } from 'valibot';
import {
  add as addToSet,
  checkpoint as checkpointSet,
  create as createSet,
  delete as deleteFromSet,
  recordChanges,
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

const ALL_PART_KEYS = Object.freeze(['hasPart', 'isPartOf'] as const);

type NodeUpdateResult = {
  /** Net changes made to sets during the update, used by the graph to maintain aliases and auto-inverse parts. */
  readonly changes: {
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

// Values must be JSON-serializable, holes are rejected as they read as `undefined`.
const customPropertyValueSchema = array(union([boolean(), number(), string()]));
const nodeIdentifierPlainSetSchema = set(nodeIdentifierSchema);
const temporalSchema = pipe(string(), isoTimestamp());
const typeSetSchema = set(string());

function assertNodeIdentifier(value: unknown): void {
  if (!is(nodeIdentifierSchema, value)) {
    throw new TypeError('Value must be a node identifier');
  }
}

function assertType(value: unknown): void {
  if (typeof value !== 'string') {
    throw new TypeError('Value of "@type" must be a string');
  }
}

const NO_SET_CHANGES: JournaledSetChanges<never> = Object.freeze({ added: EMPTY_SET, removed: EMPTY_SET });

/**
 * Set-valued property of a node, e.g. "@type", "hasPart", "identifier", and "isPartOf".
 *
 * Assigning the property replaces the set with a new one, so the set previously held by userland keeps its values,
 * e.g. switching values between 2 properties.
 */
class SetProperty<T> {
  constructor(values: Iterable<T> | undefined, assertValue: (value: unknown) => void) {
    this.#assertValue = assertValue;
    this.current = this.#checkpointed = createSet<T>(values, assertValue);
  }

  /** The set attached to the node. */
  current: JournaledSet<T>;

  #assertValue: (value: unknown) => void;

  /** The set attached to the node at the last checkpoint or restore. */
  #checkpointed: JournaledSet<T>;

  /** The set attached to the node when recording started. */
  #base: JournaledSet<T> | undefined;
  /** Values of the base set when recording started, only populated after the set is replaced. */
  #baseValues: Set<T> | undefined;
  #stopRecordingBase: (() => JournaledSetChanges<T>) | undefined;
  /** Stops recording of sets created during the recording, reused across sessions to reduce memory pressure. */
  #stopRecordingReplacements: (() => unknown)[] | undefined;

  /** The base set of the last journaling session, used by `revert()`, `undefined` if it cannot be reverted. */
  #lastBase: JournaledSet<T> | undefined;
  /** Values of the base set when the last journaling session started, only populated if the set was replaced. */
  #lastBaseValues: Set<T> | undefined;
  /** Net changes of the last journaling session. */
  #lastChanges: JournaledSetChanges<T> | undefined;

  checkpoint(): void {
    checkpointSet(this.current);

    this.#checkpointed = this.current;
    this.#lastBase = this.#lastBaseValues = this.#lastChanges = undefined;
  }

  /** Replaces the attached set with a new set of the values, values must be validated. Must be called while recording. */
  replace(values: Iterable<T>): void {
    const base = this.#base;

    if (!base) {
      throw new Error('Set can only be replaced while its changes are being recorded');
    }

    if (!this.#baseValues) {
      // Rebuild values of the base set when recording started, then resume recording, so the detached set remain writable.
      const { added, removed } = this.#stopRecordingBase?.() ?? NO_SET_CHANGES;
      const baseValues = new Set(base);

      for (const value of added) {
        baseValues.delete(value);
      }

      for (const value of removed) {
        baseValues.add(value);
      }

      this.#baseValues = baseValues;
      this.#stopRecordingBase = recordChanges(base);
    }

    const next = createSet<T>(values, this.#assertValue);

    (this.#stopRecordingReplacements ??= []).push(recordChanges(next));

    this.current = next;
  }

  restore(): void {
    const checkpointed = this.#checkpointed;

    restoreSet(checkpointed);

    this.current = checkpointed;
    this.#lastBase = this.#lastBaseValues = this.#lastChanges = undefined;
  }

  /**
   * Reverts changes made during the last journaling session, including replacements, must be called after journaling stopped.
   *
   * Changes are made via friend functions, so they are still journaled and could be restored to the last checkpoint.
   */
  revert(): void {
    const base = this.#lastBase;
    const baseValues = this.#lastBaseValues;
    const changes = this.#lastChanges;

    if (!base || !changes) {
      throw new Error('Set can only be reverted after journaling stopped');
    }

    this.#lastBase = this.#lastBaseValues = this.#lastChanges = undefined;

    if (baseValues) {
      // The set was replaced, the detached base set may have been modified afterward, rebuild it from its values.
      for (const value of base) {
        baseValues.has(value) || deleteFromSet(base, value);
      }

      for (const value of baseValues) {
        addToSet(base, value);
      }
    } else {
      for (const value of changes.added) {
        deleteFromSet(base, value);
      }

      for (const value of changes.removed) {
        addToSet(base, value);
      }
    }

    this.current = base;
  }

  /**
   * Starts journaling changes, sets can only be modified or replaced by userland while journaling.
   *
   * Returns a function to stop journaling, which returns net changes between the set when journaling started and the current set.
   */
  journal(): () => JournaledSetChanges<T> {
    if (this.#base) {
      throw new Error('Changes are already being recorded');
    }

    this.#base = this.current;
    this.#baseValues = this.#lastBase = this.#lastBaseValues = this.#lastChanges = undefined;
    this.#stopRecordingBase = recordChanges(this.current);

    let stopped = false;

    return () => {
      if (stopped) {
        throw new Error('Recording has already been stopped');
      }

      stopped = true;

      const base = this.#base;
      const baseChanges = this.#stopRecordingBase?.() ?? NO_SET_CHANGES;
      const baseValues = this.#baseValues;
      const stopRecordingReplacements = this.#stopRecordingReplacements;

      this.#base = this.#baseValues = this.#stopRecordingBase = undefined;
      this.#lastBase = base;
      this.#lastBaseValues = baseValues;

      if (stopRecordingReplacements?.length) {
        for (const stopRecording of stopRecordingReplacements) {
          stopRecording();
        }

        stopRecordingReplacements.length = 0;
      }

      if (!baseValues) {
        return (this.#lastChanges = baseChanges);
      }

      let added: Set<T> | undefined;
      let removed: Set<T> | undefined;

      for (const value of this.current) {
        baseValues.has(value) || (added ??= new Set()).add(value);
      }

      for (const value of baseValues) {
        this.current.has(value) || (removed ??= new Set()).add(value);
      }

      return (this.#lastChanges =
        added || removed ? { added: added ?? EMPTY_SET, removed: removed ?? EMPTY_SET } : NO_SET_CHANGES);
    };
  }
}

/** Points from the proxy target to the node (proxy), so the shared proxy handler can reach private members. */
const SELF = Symbol();

// Populated by the static block of `NodeImpl`, as traps need to access private members.
let proxyHandler: ProxyHandler<object>;

/** Constructs `this` as a proxy, so private fields of subclass are installed on the proxy. */
class ProxyBase {
  constructor() {
    const target = Object.create(new.target.prototype);
    const proxy = new Proxy(target, proxyHandler);

    // Configurable, so it can be hidden by the "getOwnPropertyDescriptor" and "ownKeys" traps.
    Object.defineProperty(target, SELF, { configurable: true, value: proxy });

    return proxy;
  }
}

function nodeOf(target: object): NodeImpl {
  return (target as { [SELF]: NodeImpl })[SELF];
}

let _addPart: (node: NodeImpl, key: PartKey, identifier: NodeIdentifier) => boolean;
let _deletePart: (node: NodeImpl, key: PartKey, identifier: NodeIdentifier) => boolean;
let _revertUpdate: (node: NodeImpl) => void;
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
 * - `@type`, required, works like `Set<string>`, defaults to `"Thing"`, must contain at least 1 value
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
class NodeImpl extends ProxyBase implements Node {
  constructor(id: NodeIdentifier) {
    super();

    if (!is(nodeIdentifierSchema, id)) {
      throw new TypeError('"@id" must be a node identifier');
    }

    this.#atId = id;
  }

  /**
   * Always `undefined`, assumed "https://schema.org".
   *
   * Note: `declare` is needed for things handled by `Proxy` and not concretely exposed.
   */
  declare readonly '@context': undefined;
  [key: string]: unknown;

  #atId: NodeIdentifier;
  #atType = new SetProperty<string>(['Thing'], assertType);
  /** Lazily created, as most nodes may not have custom properties. */
  #customProperties: UndoableMap<string, CustomProperty> | undefined;
  #hasPart = new SetProperty<NodeIdentifier>(undefined, assertNodeIdentifier);
  #identifier = new SetProperty<NodeIdentifier>(undefined, assertNodeIdentifier);
  #isPartOf = new SetProperty<NodeIdentifier>(undefined, assertNodeIdentifier);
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
   * Keys of custom properties modified during the current `update()`, they are validated on completion.
   *
   * Lazily created and reused across sessions to reduce memory pressure, it is cleared when `update()` completes or fails.
   */
  #modifiedCustomKeys: Set<string> | undefined;

  /**
   * Values of arrays when they were first modified in-place during the last `update()`, used by `#revert()`.
   *
   * Lazily created and reused across sessions to reduce memory pressure, it is cleared on next `update()`, checkpoint, or restore.
   */
  #arraySnapshots: Map<UndoableArray<CustomPropertyValue>, readonly CustomPropertyValue[]> | undefined;
  /**
   * Custom properties when they were first replaced or removed during the last `update()`, used by `#revert()`.
   *
   * Lazily created and reused across sessions to reduce memory pressure, it is cleared on next `update()`, checkpoint, or restore.
   */
  #customPropertySnapshots: Map<string, CustomProperty | undefined> | undefined;
  /** Presence bits when the last `update()` started, used by `#revert()`. */
  #revertPresence = 0;
  /** "temporal" when the last `update()` started, used by `#revert()`. */
  #revertTemporal: string | undefined;
  /** `true` if the last `update()` could be reverted. */
  #revertible = false;

  static {
    _addPart = (node, key, identifier) => {
      if (!addToSet((key === 'hasPart' ? node.#hasPart : node.#isPartOf).current, identifier)) {
        return false;
      }

      node.#presence |= key === 'hasPart' ? PRESENCE_HAS_PART : PRESENCE_IS_PART_OF;

      return true;
    };

    _deletePart = (node, key, identifier) => {
      const partSet = (key === 'hasPart' ? node.#hasPart : node.#isPartOf).current;

      if (!deleteFromSet(partSet, identifier)) {
        return false;
      }

      partSet.size || (node.#presence &= ~(key === 'hasPart' ? PRESENCE_HAS_PART : PRESENCE_IS_PART_OF));

      return true;
    };

    _revertUpdate = node => node.#revert();
    _update = (node, updater) => node.#update(updater);

    proxyHandler = {
      defineProperty() {
        throw new TypeError('Cannot define property on a node, assign the property instead');
      },
      deleteProperty(target, key) {
        const node = nodeOf(target);

        if (typeof key !== 'string') {
          throw new TypeError('Cannot delete symbol property of a node');
        } else if (STANDARD_KEYS.has(key)) {
          node[key] = undefined;
        } else {
          node.#setCustomProperty(key, undefined);
        }

        return true;
      },
      get(target, key, receiver) {
        if (typeof key === 'string' && !STANDARD_KEYS.has(key)) {
          const customProperty = nodeOf(target).#customProperties?.get(key);

          if (customProperty) {
            return customProperty.exposed;
          }
        }

        return Reflect.get(target, key, receiver);
      },
      getOwnPropertyDescriptor(target, key) {
        const node = nodeOf(target);

        return typeof key === 'string' && node.#hasOwn(key)
          ? { configurable: true, enumerable: true, value: node[key], writable: key !== '@id' }
          : undefined;
      },
      has(target, key) {
        if (typeof key === 'string') {
          const node = nodeOf(target);

          if (STANDARD_KEYS.has(key) || node.#hasOwn(key)) {
            return node.#hasOwn(key);
          }
        }

        return key !== SELF && Reflect.has(target, key);
      },
      ownKeys(target) {
        return nodeOf(target).#ownKeys();
      },
      preventExtensions() {
        throw new TypeError('Cannot prevent extensions on a node');
      },
      set(target, key, value, receiver) {
        if (typeof key !== 'string') {
          throw new TypeError('Cannot set symbol property on a node');
        } else if (STANDARD_KEYS.has(key)) {
          return Reflect.set(target, key, value, receiver);
        }

        nodeOf(target).#setCustomProperty(key, value);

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

    if (typeof value === 'undefined') {
      throw new TypeError('"@type" of a node is required');
    }

    this.#replaceSetValues(this.#atType, value, typeSetSchema, '"@type" must be a Set of string');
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

    if (typeof value === 'undefined') {
      // Replaced instead of cleared, userland may still hold the set.
      this.#presence & PRESENCE_IDENTIFIER && this.#identifier.replace(EMPTY_SET);
      this.#presence &= ~PRESENCE_IDENTIFIER;

      return;
    } else if (value instanceof Set && value.has(this.#atId)) {
      throw new Error('Value of "@id" must not appear in the "identifier" property');
    }

    this.#replaceSetValues(
      this.#identifier,
      value,
      nodeIdentifierPlainSetSchema,
      '"identifier" must be a Set of node identifier'
    );

    this.#presence |= PRESENCE_IDENTIFIER;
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

    if (typeof value !== 'undefined' && !is(temporalSchema, value)) {
      throw new TypeError('"temporal" must be an ISO timestamp');
    }

    // String is immutable, it is safe to share.
    this.#temporal = value;
  }

  #assertUpdating(): void {
    if (!this.#isUpdating) {
      throw new Error('Node can only be modified inside the updater');
    }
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

  /**
   * Replaces the set with a new set copied from the value, values are validated before modifying anything.
   *
   * The set is replaced instead of modified in-place, userland may still hold the set, e.g. switching values between 2 properties.
   */
  #replaceSetValues<T extends string>(
    target: SetProperty<T>,
    value: unknown,
    schema: typeof nodeIdentifierPlainSetSchema | typeof typeSetSchema,
    message: string
  ): void {
    if (value === target.current) {
      return;
    } else if (!is(schema, value)) {
      throw new TypeError(message);
    }

    target.replace(value as unknown as ReadonlySet<T>);
  }

  #setPartSet(key: PartKey, value: unknown): void {
    this.#assertUpdating();

    const partSet = key === 'hasPart' ? this.#hasPart : this.#isPartOf;
    const bit = key === 'hasPart' ? PRESENCE_HAS_PART : PRESENCE_IS_PART_OF;

    if (typeof value === 'undefined') {
      // Replaced instead of cleared, userland may still hold the set.
      this.#presence & bit && partSet.replace(EMPTY_SET);
      this.#presence &= ~bit;

      return;
    } else if (value instanceof Set && value.has(this.#atId)) {
      throw new Error(`"${key}" property must not contains "@id" or "identifier" of this node`);
    }

    this.#replaceSetValues(partSet, value, nodeIdentifierPlainSetSchema, `"${key}" must be a Set of node identifier`);

    this.#presence |= bit;
  }

  #createCustomProperty(key: string, values: readonly CustomPropertyValue[]): CustomProperty {
    const array = createUndoableArray<CustomPropertyValue>(values);

    const assertWritable = (): void => {
      this.#assertUpdating();

      const arraySnapshots = (this.#arraySnapshots ??= new Map());

      arraySnapshots.has(array) || arraySnapshots.set(array, Array.from(array));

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

  #deleteCustomProperty(key: string): void {
    this.#snapshotCustomProperty(key);
    this.#customProperties?.delete(key);
  }

  #setCustomProperty(key: string, value: unknown): void {
    this.#assertUpdating();

    if (key.startsWith('@')) {
      if (typeof value === 'undefined') {
        // Unsupported properties never exist, nothing to remove, e.g. `{ "@context": undefined }`.
        return;
      }

      throw new TypeError(`Property "${key}" is not supported`);
    }

    const customProperty = this.#customProperties?.get(key);

    if (typeof value === 'undefined') {
      customProperty && this.#deleteCustomProperty(key);

      return;
    } else if (customProperty && value === customProperty.exposed) {
      return;
    } else if (!is(customPropertyValueSchema, value)) {
      throw new TypeError(`Value of "${key}" must be an array of boolean, number, or string, without holes`);
    }

    (this.#modifiedCustomKeys ??= new Set()).add(key);
    this.#snapshotCustomProperty(key);

    // Always replace with a new array instead of overwriting the existing one in place.
    // Userland may still hold the existing array, e.g. switching values between 2 properties.
    (this.#customProperties ??= createUndoableMap()).set(key, this.#createCustomProperty(key, value));
  }

  /** Saves the custom property before it is first replaced or removed during `update()`, so it could be reverted. */
  #snapshotCustomProperty(key: string): void {
    const customPropertySnapshots = (this.#customPropertySnapshots ??= new Map());

    customPropertySnapshots.has(key) || customPropertySnapshots.set(key, this.#customProperties?.get(key));
  }

  #update(updater: () => void): NodeUpdateResult {
    if (this.#isUpdating) {
      throw new Error('Cannot call update() in another update()');
    }

    // Sets are writable by userland only while they are being recorded.
    const atTypeStopJournaling = this.#atType.journal();
    const hasPartStopJournaling = this.#hasPart.journal();
    const identifierStopJournaling = this.#identifier.journal();
    const isPartOfStopJournaling = this.#isPartOf.journal();

    let changes: NodeUpdateResult['changes'];

    this.#arraySnapshots?.clear();
    this.#customPropertySnapshots?.clear();
    this.#revertPresence = this.#presence;
    this.#revertTemporal = this.#temporal;
    this.#revertible = false;
    this.#isUpdating = true;

    let succeeded = false;

    try {
      updater();

      succeeded = true;
    } finally {
      // Absent sets must be empty, e.g. a set emptied by userland then removed.
      this.#presence & PRESENCE_HAS_PART || this.#hasPart.current.clear();
      this.#presence & PRESENCE_IDENTIFIER || this.#identifier.current.clear();
      this.#presence & PRESENCE_IS_PART_OF || this.#isPartOf.current.clear();

      this.#isUpdating = false;

      atTypeStopJournaling();

      changes = {
        hasPart: hasPartStopJournaling(),
        identifier: identifierStopJournaling(),
        isPartOf: isPartOfStopJournaling()
      };

      this.#revertible = true;

      succeeded || this.#revert();
    }

    try {
      this.#validate(changes);
    } catch (error) {
      this.#revert();

      throw error;
    }

    return {
      changes,
      commit: (this.#commit ??= mode => (mode === 'checkpoint' ? this.#checkpoint() : this.#restore()))
    };
  }

  /** Validates the node after `update()`, removes empty custom properties and absent sets. */
  #validate(changes: NodeUpdateResult['changes']): void {
    // Sets could be replaced during the update, read them after the update.
    const hasPart = this.#hasPart.current;
    const identifier = this.#identifier.current;
    const isPartOf = this.#isPartOf.current;

    if (!this.#atType.current.size) {
      throw new Error('"@type" must contain at least 1 value');
    }

    const customProperties = this.#customProperties;
    const modifiedCustomKeys = this.#modifiedCustomKeys;

    if (customProperties && modifiedCustomKeys?.size) {
      try {
        // Only modified custom properties are validated.
        for (const key of modifiedCustomKeys) {
          const customProperty = customProperties.get(key);

          if (!customProperty) {
            continue;
          } else if (!is(customPropertyValueSchema, customProperty.array)) {
            throw new TypeError(`Value of "${key}" must be an array of boolean, number, or string, without holes`);
          }

          customProperty.array.length || this.#deleteCustomProperty(key);
        }
      } finally {
        modifiedCustomKeys.clear();
      }
    }

    // Empty sets are absent.
    this.#presence =
      (hasPart.size && PRESENCE_HAS_PART) |
      (identifier.size && PRESENCE_IDENTIFIER) |
      (isPartOf.size && PRESENCE_IS_PART_OF);

    // Only added values are validated, this is O(changes).
    const atId = this.#atId;

    for (const alias of changes.identifier.added) {
      if (alias === atId) {
        throw new Error('Value of "@id" must not appear in the "identifier" property');
      } else if (hasPart.has(alias)) {
        throw new Error('"hasPart" property must not contains "@id" or "identifier" of this node');
      } else if (isPartOf.has(alias)) {
        throw new Error('"isPartOf" property must not contains "@id" or "identifier" of this node');
      }
    }

    for (const key of ALL_PART_KEYS) {
      for (const partId of changes[key].added) {
        if (partId === atId || identifier.has(partId)) {
          throw new Error(`"${key}" property must not contains "@id" or "identifier" of this node`);
        }
      }
    }
  }

  /** Discards data of the last `update()` which is only needed by `#revert()`. */
  #discardRevert(): void {
    this.#revertible = false;
    this.#arraySnapshots?.clear();
    this.#customPropertySnapshots?.clear();
  }

  /** Reverts changes made during the last `update()`, changes are still journaled and could be restored to the last checkpoint. */
  #revert(): void {
    if (!this.#revertible) {
      throw new Error('Only the last update() can be reverted, before any other changes');
    }

    this.#revertible = false;

    this.#atType.revert();
    this.#hasPart.revert();
    this.#identifier.revert();
    this.#isPartOf.revert();

    const arraySnapshots = this.#arraySnapshots;

    if (arraySnapshots?.size) {
      for (const [array, values] of arraySnapshots) {
        array.length = values.length;

        for (let index = 0; index < values.length; index++) {
          array[index] = values[index] as CustomPropertyValue;
        }
      }

      arraySnapshots.clear();
    }

    const customPropertySnapshots = this.#customPropertySnapshots;

    if (customPropertySnapshots?.size) {
      const customProperties = this.#customProperties;

      for (const [key, customProperty] of customPropertySnapshots) {
        customProperty ? customProperties?.set(key, customProperty) : customProperties?.delete(key);
      }

      customPropertySnapshots.clear();
    }

    this.#modifiedCustomKeys?.clear();
    this.#presence = this.#revertPresence;
    this.#temporal = this.#revertTemporal;
  }

  #checkpoint(): void {
    this.#discardRevert();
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

    this.#checkpointTemporal = this.#temporal;
  }

  #restore(): void {
    this.#discardRevert();
    this.#atType.restore();
    this.#hasPart.restore();
    this.#identifier.restore();
    this.#isPartOf.restore();

    const hasPart = this.#hasPart.current;
    const identifier = this.#identifier.current;
    const isPartOf = this.#isPartOf.current;

    this.#customProperties?.[UndoableSymbol.restore]();

    const dirtyArrays = this.#dirtyArrays;

    if (dirtyArrays?.size) {
      for (const array of dirtyArrays) {
        array[UndoableSymbol.restore]();
      }

      dirtyArrays.clear();
    }

    this.#presence =
      (hasPart.size && PRESENCE_HAS_PART) |
      (identifier.size && PRESENCE_IDENTIFIER) |
      (isPartOf.size && PRESENCE_IS_PART_OF);
    this.#temporal = this.#checkpointTemporal;
  }
}

/** Adds an identifier to "hasPart" or "isPartOf" of the node, bypassing `update()`, returns `true` if it was added. */
function addPart(node: NodeImpl, key: PartKey, identifier: NodeIdentifier): boolean {
  return _addPart(node, key, identifier);
}

/**
 * Bulk-edits the node to be the same as the passing object via setters, properties not in the object are removed.
 *
 * Must be called inside `update()`. "@id" is skipped as it cannot be changed.
 */
function assign(node: NodeImpl, init: object): void {
  for (const key of Object.keys(node)) {
    key === '@id' || Object.hasOwn(init, key) || delete node[key];
  }

  for (const [key, value] of Object.entries(init)) {
    key === '@id' || (node[key] = value);
  }
}

/** Deletes an identifier from "hasPart" or "isPartOf" of the node, bypassing `update()`, returns `true` if it was deleted. */
function deletePart(node: NodeImpl, key: PartKey, identifier: NodeIdentifier): boolean {
  return _deletePart(node, key, identifier);
}

/**
 * Reverts changes made during the last `update()`, e.g. the graph found a conflict after the update.
 *
 * Must be called right after `update()` returned, before any other changes to the node, otherwise, throw.
 */
function revertUpdate(node: NodeImpl): void {
  _revertUpdate(node);
}

/**
 * Unlocks the node and calls the updater, throws if nested.
 *
 * After the updater returns, the node is validated. When the updater or the validation throws, changes made during
 * this update are reverted. Changes are still journaled, the caller could restore the node to the last checkpoint via
 * the commit function, which is stable per node and could be obtained earlier.
 */
function update(node: NodeImpl, updater: () => void): NodeUpdateResult {
  return _update(node, updater);
}

export {
  addPart,
  assign,
  deletePart,
  NodeImpl,
  revertUpdate,
  update,
  type CustomPropertyValue,
  type NodeCommit,
  type NodeUpdateResult,
  type PartKey
};
