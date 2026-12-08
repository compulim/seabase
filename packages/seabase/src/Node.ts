import {
  createUndoableArray,
  createUndoableMap,
  Symbol as UndoableSymbol,
  type UndoableArray,
  type UndoableMap
} from '@compulim/undoability';
import { array, boolean, is, number, set, string, union } from 'valibot';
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
import { nodeIdentifierSchema, type NodeIdentifier } from './schema/NodeIdentifier.ts';

type CustomPropertyValue = boolean | number | string;

/** Saves (`"checkpoint"`) or discards (`"restore"`) all changes made to the node since the last checkpoint or restore. */
type NodeCommit = (mode: 'checkpoint' | 'restore') => void;

type PartKey = 'hasPart' | 'isPartOf';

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

const HAS_PART = 1;
const IDENTIFIER = 2;
const IS_PART_OF = 4;

const STANDARD_KEYS: ReadonlySet<string> = new Set(['@id', '@type', 'hasPart', 'identifier', 'isPartOf', 'temporal']);

// Values must be JSON-serializable, holes are rejected as they read as `undefined`.
const customPropertyValueSchema = array(union([boolean(), number(), string()]));
const nodeIdentifierPlainSetSchema = set(nodeIdentifierSchema);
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

function throwFrozenDate(): never {
  throw new TypeError('"temporal" of a node cannot be modified, assign a new Date instead');
}

/** `Date` which cannot be modified via its methods, so "temporal" can only be changed via the setter. */
class FrozenDate extends Date {
  constructor(time: number) {
    super(time);

    Object.freeze(this);
  }

  static {
    for (const name of Object.getOwnPropertyNames(Date.prototype)) {
      name.startsWith('set') &&
        Object.defineProperty(FrozenDate.prototype, name, {
          configurable: true,
          value: throwFrozenDate,
          writable: true
        });
    }
  }
}

/** Points from the proxy target to the node (proxy), so the shared proxy handler can reach private members. */
const SELF = Symbol();

// Populated by the static block of `Node`, as traps need to access private members.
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

function nodeOf(target: object): Node {
  return (target as { [SELF]: Node })[SELF];
}

let _addPart: (node: Node, key: PartKey, identifier: NodeIdentifier) => boolean;
let _deletePart: (node: Node, key: PartKey, identifier: NodeIdentifier) => boolean;
let _update: (node: Node, updater: () => void) => NodeUpdateResult;

/**
 * Node of the graph.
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
 * - `temporal`, optional, frozen `Date`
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
class Node extends ProxyBase {
  constructor(id: NodeIdentifier) {
    super();

    if (!is(nodeIdentifierSchema, id)) {
      throw new TypeError('"@id" must be a node identifier');
    }

    this.#atId = id;
  }

  // Declared as fields instead of accessors, otherwise, TypeScript drops them from the type of spread (`{ ...node }`).
  // Accessors are defined on the prototype by the static block.
  // Also validated at runtime, the setter throws.
  /** Always `undefined`, assumed "https://schema.org". */
  declare readonly '@context': undefined;
  declare readonly '@id': NodeIdentifier;
  declare '@type': Set<string>;
  declare hasPart: Set<NodeIdentifier> | undefined;
  declare identifier: Set<NodeIdentifier> | undefined;
  declare isPartOf: Set<NodeIdentifier> | undefined;
  declare temporal: Date | undefined;
  [key: string]: unknown;

  #atId: NodeIdentifier;
  #atType = createSet<string>(['Thing'], assertType);
  #hasPart = createSet<NodeIdentifier>(undefined, assertNodeIdentifier);
  #identifier = createSet<NodeIdentifier>(undefined, assertNodeIdentifier);
  #isPartOf = createSet<NodeIdentifier>(undefined, assertNodeIdentifier);
  /** Bits of optional sets which are present, a set could be present and empty during `update()`. */
  #presence = 0;
  #temporal: Date | undefined;
  #checkpointTemporal: Date | undefined;
  /** Lazily created, as most nodes may not have custom properties. */
  #customProperties: UndoableMap<string, CustomProperty> | undefined;
  /**
   * Arrays modified since the last checkpoint or restore, including those which are no longer attached.
   *
   * Lazily created and reused across sessions to reduce memory pressure, it is cleared on checkpoint or restore.
   */
  #dirtyArrays: Set<UndoableArray<CustomPropertyValue>> | undefined;
  /**
   * Keys of custom properties modified during the current `update()`, they are validated on completion.
   *
   * Lazily created and reused across sessions to reduce memory pressure, it is cleared before and after `update()`.
   */
  #modifiedCustomKeys: Set<string> | undefined;
  #isUpdating = false;
  #commit: NodeCommit | undefined;

  static {
    _addPart = (node, key, identifier) => {
      if (!addToSet(key === 'hasPart' ? node.#hasPart : node.#isPartOf, identifier)) {
        return false;
      }

      node.#presence |= key === 'hasPart' ? HAS_PART : IS_PART_OF;

      return true;
    };

    _deletePart = (node, key, identifier) => {
      const partSet = key === 'hasPart' ? node.#hasPart : node.#isPartOf;

      if (!deleteFromSet(partSet, identifier)) {
        return false;
      }

      partSet.size || (node.#presence &= ~(key === 'hasPart' ? HAS_PART : IS_PART_OF));

      return true;
    };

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

    Object.defineProperties(Node.prototype, {
      '@id': {
        configurable: true,
        get(this: Node) {
          return this.#atId;
        },
        set() {
          throw new TypeError('"@id" of a node cannot be changed');
        }
      },
      '@type': {
        configurable: true,
        get(this: Node) {
          return this.#atType;
        },
        set(this: Node, value: unknown) {
          this.#assertUpdating();

          if (typeof value === 'undefined') {
            throw new TypeError('"@type" of a node is required');
          }

          this.#replaceSetValues(this.#atType, value, typeSetSchema, '"@type" must be a Set of string');
        }
      },
      hasPart: {
        configurable: true,
        get(this: Node) {
          return this.#presence & HAS_PART ? this.#hasPart : undefined;
        },
        set(this: Node, value: unknown) {
          this.#setPartSet('hasPart', value);
        }
      },
      identifier: {
        configurable: true,
        get(this: Node) {
          return this.#presence & IDENTIFIER ? this.#identifier : undefined;
        },
        set(this: Node, value: unknown) {
          this.#assertUpdating();

          if (typeof value === 'undefined') {
            this.#identifier.clear();
            this.#presence &= ~IDENTIFIER;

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

          this.#presence |= IDENTIFIER;
        }
      },
      isPartOf: {
        configurable: true,
        get(this: Node) {
          return this.#presence & IS_PART_OF ? this.#isPartOf : undefined;
        },
        set(this: Node, value: unknown) {
          this.#setPartSet('isPartOf', value);
        }
      },
      temporal: {
        configurable: true,
        get(this: Node) {
          return this.#temporal;
        },
        set(this: Node, value: unknown) {
          this.#assertUpdating();

          if (typeof value === 'undefined' || value instanceof FrozenDate) {
            // FrozenDate cannot be modified, it is safe to share.
            this.#temporal = value;
          } else if (value instanceof Date && !isNaN(value.getTime())) {
            this.#temporal = new FrozenDate(value.getTime());
          } else {
            throw new TypeError('"temporal" must be a valid Date');
          }
        }
      }
    });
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
        return !!(this.#presence & HAS_PART);

      case 'identifier':
        return !!(this.#presence & IDENTIFIER);

      case 'isPartOf':
        return !!(this.#presence & IS_PART_OF);

      case 'temporal':
        return !!this.#temporal;

      default:
        return !!this.#customProperties?.has(key);
    }
  }

  #ownKeys(): string[] {
    const keys = ['@id', '@type'];
    const presence = this.#presence;

    presence & IDENTIFIER && keys.push('identifier');
    presence & HAS_PART && keys.push('hasPart');
    presence & IS_PART_OF && keys.push('isPartOf');
    this.#temporal && keys.push('temporal');

    if (this.#customProperties) {
      for (const key of this.#customProperties.keys()) {
        keys.push(key);
      }
    }

    return keys;
  }

  /** Bulk-edits the set by adding/removing values as needed, values are validated before modifying anything. */
  #replaceSetValues<T extends string>(
    target: JournaledSet<T>,
    value: unknown,
    schema: typeof nodeIdentifierPlainSetSchema | typeof typeSetSchema,
    message: string
  ): void {
    if (value === target) {
      return;
    } else if (!is(schema, value)) {
      throw new TypeError(message);
    }

    const values = value as unknown as ReadonlySet<T>;

    for (const existing of target) {
      values.has(existing) || target.delete(existing);
    }

    for (const added of values) {
      target.add(added);
    }
  }

  #setPartSet(key: PartKey, value: unknown): void {
    this.#assertUpdating();

    const partSet = key === 'hasPart' ? this.#hasPart : this.#isPartOf;
    const bit = key === 'hasPart' ? HAS_PART : IS_PART_OF;

    if (typeof value === 'undefined') {
      partSet.clear();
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

    if (key.startsWith('@')) {
      if (typeof value === 'undefined') {
        // Unsupported properties never exist, nothing to remove, e.g. `{ "@context": undefined }`.
        return;
      }

      throw new TypeError(`Property "${key}" is not supported`);
    }

    const customProperty = this.#customProperties?.get(key);

    if (typeof value === 'undefined') {
      customProperty && this.#customProperties?.delete(key);

      return;
    } else if (customProperty && value === customProperty.exposed) {
      return;
    } else if (!is(customPropertyValueSchema, value)) {
      throw new TypeError(`Value of "${key}" must be an array of boolean, number, or string, without holes`);
    }

    (this.#modifiedCustomKeys ??= new Set()).add(key);

    if (customProperty) {
      // Copy before modifying, the value could be another view of the same array.
      const values = Array.from(value);
      const { exposed } = customProperty;

      exposed.length = 0;

      for (const item of values) {
        exposed.push(item);
      }
    } else {
      (this.#customProperties ??= createUndoableMap()).set(key, this.#createCustomProperty(key, value));
    }
  }

  #update(updater: () => void): NodeUpdateResult {
    if (this.#isUpdating) {
      throw new Error('Cannot call update() in another update()');
    }

    const atType = this.#atType;
    const hasPart = this.#hasPart;
    const identifier = this.#identifier;
    const isPartOf = this.#isPartOf;

    // Sets are writable by userland only while they are being recorded.
    const stopRecordingAtType = recordChanges(atType);
    const stopRecordingHasPart = recordChanges(hasPart);
    const stopRecordingIdentifier = recordChanges(identifier);
    const stopRecordingIsPartOf = recordChanges(isPartOf);

    let changes: NodeUpdateResult['changes'];

    this.#modifiedCustomKeys?.clear();
    this.#isUpdating = true;

    try {
      updater();
    } finally {
      // Userland may still hold reference to a removed set and modify it, empty them as they are absent.
      this.#presence & HAS_PART || hasPart.clear();
      this.#presence & IDENTIFIER || identifier.clear();
      this.#presence & IS_PART_OF || isPartOf.clear();

      this.#isUpdating = false;

      stopRecordingAtType();

      changes = {
        hasPart: stopRecordingHasPart(),
        identifier: stopRecordingIdentifier(),
        isPartOf: stopRecordingIsPartOf()
      };
    }

    // When anything throws, we keep everything as-is, the graph should restore the node via the commit function.
    if (!atType.size) {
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

          customProperty.array.length || customProperties.delete(key);
        }
      } finally {
        modifiedCustomKeys.clear();
      }
    }

    // Empty sets are absent.
    this.#presence = (hasPart.size && HAS_PART) | (identifier.size && IDENTIFIER) | (isPartOf.size && IS_PART_OF);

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

    for (const key of ['hasPart', 'isPartOf'] as const) {
      for (const partId of changes[key].added) {
        if (partId === atId || identifier.has(partId)) {
          throw new Error(`"${key}" property must not contains "@id" or "identifier" of this node`);
        }
      }
    }

    return {
      changes,
      commit: (this.#commit ??= mode => (mode === 'checkpoint' ? this.#checkpoint() : this.#restore()))
    };
  }

  #checkpoint(): void {
    checkpointSet(this.#atType);
    checkpointSet(this.#hasPart);
    checkpointSet(this.#identifier);
    checkpointSet(this.#isPartOf);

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
    const hasPart = this.#hasPart;
    const identifier = this.#identifier;
    const isPartOf = this.#isPartOf;

    restoreSet(this.#atType);
    restoreSet(hasPart);
    restoreSet(identifier);
    restoreSet(isPartOf);

    this.#customProperties?.[UndoableSymbol.restore]();

    const dirtyArrays = this.#dirtyArrays;

    if (dirtyArrays?.size) {
      for (const array of dirtyArrays) {
        array[UndoableSymbol.restore]();
      }

      dirtyArrays.clear();
    }

    this.#presence = (hasPart.size && HAS_PART) | (identifier.size && IDENTIFIER) | (isPartOf.size && IS_PART_OF);
    this.#temporal = this.#checkpointTemporal;
  }
}

/** Adds an identifier to "hasPart" or "isPartOf" of the node, bypassing `update()`, returns `true` if it was added. */
function addPart(node: Node, key: PartKey, identifier: NodeIdentifier): boolean {
  return _addPart(node, key, identifier);
}

/**
 * Bulk-edits the node to be the same as the passing object via setters, properties not in the object are removed.
 *
 * Must be called inside `update()`. "@id" is skipped as it cannot be changed.
 */
function assign(node: Node, init: object): void {
  for (const key of Object.keys(node)) {
    key === '@id' || Object.hasOwn(init, key) || delete node[key];
  }

  for (const [key, value] of Object.entries(init)) {
    key === '@id' || (node[key] = value);
  }
}

/** Deletes an identifier from "hasPart" or "isPartOf" of the node, bypassing `update()`, returns `true` if it was deleted. */
function deletePart(node: Node, key: PartKey, identifier: NodeIdentifier): boolean {
  return _deletePart(node, key, identifier);
}

/**
 * Unlocks the node and calls the updater, throws if nested.
 *
 * After the updater returns, the node is validated. When the updater or the validation throws, changes are kept as-is,
 * the caller should restore the node via the commit function, which is stable per node and could be obtained earlier.
 */
function update(node: Node, updater: () => void): NodeUpdateResult {
  return _update(node, updater);
}

/**
 * Plain object to insert or replace a node, e.g. a literal or a spread clone of a node (`{ ...node }`).
 *
 * Same shape as `Node` without private fields, "@id" and "@type" are required and other properties are optional.
 */
type NodeInit = Pick<Node, '@id' | '@type'> & {
  [K in keyof Node as K extends '@id' | '@type' ? never : K]?: Node[K];
};

export {
  addPart,
  assign,
  deletePart,
  Node,
  update,
  type CustomPropertyValue,
  type NodeCommit,
  type NodeInit,
  type NodeUpdateResult,
  type PartKey
};
