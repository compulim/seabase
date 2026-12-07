import {
  createUndoableArray,
  createUndoableMap,
  Symbol as UndoableSymbol,
  type UndoableArray
} from '@compulim/undoability';
import { nodeIdentifierSchema, type NodeIdentifier } from './schema/NodeIdentifier';
import type { NodeIdentifierSet } from './NodeIdentifierSet';
import { parse } from 'valibot';

type CustomPropertyValue = boolean | number | string;

let _lock: () => void;
let _unlock: () => void;

function lock(node: Node): void {
  // Call node.#lock(), this is a friend (module only, not exported) member.
  _lock.call(node);
}

function unlock(node: Node): void {
  // Call node.#unlock(), this is a friend (module only, not exported) member.
  _unlock.call(node);
}

class Node {
  constructor(id: NodeIdentifier) {
    // This is like the `Undoable` object, except for those members defined.
    // Try to use more parts from `Undoable` instead of copy.
    // Mind about performance and readability.

    this.#atId = parse(nodeIdentifierSchema, id);
  }

  static {
    _lock = Node.prototype.#lock;
    _unlock = Node.prototype.#unlock;
  }

  #isLocked: boolean = false;

  #lock() {
    // Throw if already locked.
    this.#isLocked = true;
  }

  #unlock() {
    // Throw if already unlocked.
    this.#isLocked = false;
  }

  #assertUnlocked() {
    if (this.#isLocked) {
      // Throw if locked.
    }
  }

  [UndoableSymbol.checkpoint]() {
    // Checkpoint every custom properties, or properties modified.
  }

  [UndoableSymbol.restore]() {
    // Restore every custom properties, or properties modified.
  }

  // Generally, there are few properties and all of them follow the same principle:
  // - Getter will get the value (mostly container like Array or Set, rarely plain values but exists)
  //   - If it is a container, it follows the #assertUnlocked() rule
  // - Setter will do bulk edit by playing the changes into our container
  // - Userland mostly call getter and manipulate the container, sometimes do bulk edit via setter
  // - We may save value as `UndoableSet<string>` but expose as `Set<String>`, userland only use it like `Set<string>`
  // - All properties are checkpoint-able, when `checkpoint`/`restore` is called on the Node, all properties (custom, @type, everything) will be checkpointed/restored
  // - #lock()/#unlock() allows all properties (including value of containers) to be locked so they cannot be edited, feel much like freeze (with seal) but unfreezeable
  // - All inputs need to be validated, do not trust TypeScript
  //
  // Standard properties:
  // - @id, required, set at constructor, constant and not modifiable
  // - @type, required, set at constructor, must contains at least 1 value
  // - isPartOf/hasPart, optional, works like Set<NodeIdentifier>
  // - identifier, optional, works like Set<string>, its value must not include @id (throw when `identifier.some(value => value === atId)`)
  // - dateCreated, optional, frozen `Date`
  //
  // Outside of the standard properties, other properties are custom properties (extend at userland's will), must be `JSONValue[]`.
  // The `someValue` below is an example of how it works.

  #customProperties = createUndoableMap<string, UndoableArray<CustomPropertyValue>>();

  // This is custom property, its value must be array of primitives.
  // The name is anything other than those standard members (isPartOf/hasPart/@id/@type, etc).
  // If unlocked, the array can be modified but checkpointed (see checkpoint/restore function above).
  // Probably should use UndoableArray here.
  get someValue(): CustomPropertyValue[] | undefined {
    // This should be any property name other than those members defined in Node class.
    return this.#customProperties.get('someValue');
  }

  set someValue(values: readonly CustomPropertyValue[]) {
    // Bulk editing of content of custom properties.
    this.#assertUnlocked();

    let ourValues = this.#customProperties.get('someValue');

    if (!ourValues) {
      ourValues = createUndoableArray<CustomPropertyValue>();
      this.#customProperties.set('someValue', ourValues);
    }

    // UndoableArray don't have clear(), don't add it there, it's another package.
    // But the idea here is to copy every value into the `ourValues`, which is checkpointable.
    ourValues.clear();

    for (const value of values) {
      // Validate value is valid.
      ourValues.push(value);
    }
  }

  // Internally, we store NodeIdentifierSet, but externally, it operates like Set<NodeIdentifier>.
  // NodeIdentifierSet enable journaling and maybe some other stuff.
  #isPartOf: NodeIdentifierSet | undefined;

  // Similar to custom properties
  get isPartOf(): Set<NodeIdentifier> | undefined {
    // Should be backed by NodeIdentifierSet because it need to be journalable for graph auto-inversing feature.
    // isPartOf.add/delete/etc obeys the #lock/#unlock. We may need to modify NodeIdentifierSet to do this.
    return this.#isPartOf;
  }

  set isPartOf(value: Set<NodeIdentifier> | undefined): void {
    this.#assertUnlocked();

    if (this.#isPartOf) {
      // Make a cheaper version that don't clear, but add/remove as needed.
      this.#isPartOf.clear();

      if (value) {
        for (const identifier of value) {
          this.#isPartOf.add(parse(nodeIdentifierSchema, identifier));
        }
      }
    }
  }

  get hasPart(): Set<NodeIdentifier> | undefined {
    // Same as isPartOf
  }

  set hasPart(value: Set<NodeIdentifier> | undefined): void {
    // Same as isPartOf
  }

  #atId: NodeIdentifier;

  // No setter for @id because it is permanent and cannot be changed.
  get ['@id']() {
    return this.#atId;
  }

  // Should be UndoableSet<string> because checkpoint/restore, need to obey #assertUnlocked.
  #atTypes = new Set<string>(['Thing']);

  get ['@types'](): Set<string> {
    // Pretends to be Set, but it is actually UndoableSet.
    return this.#atTypes;
  }

  set ['@types'](value: Set<string>) {
    // Handle bulk modifying @types.
  }

  // Should be UndoableSet<NodeIdentifier> because checkpoint/restore, need to obey #assertUnlocked.
  #identifier: Set<NodeIdentifier> | undefined;

  get identifier(): Set<NodeIdentifier> {
    return this.#identifier;
  }

  set identifier(value: Set<NodeIdentifier>) {
    // Handle bulk modifying identifier.
  }

  #dateCreated: Date | undefined;

  get dateCreated(): Date | undefined {
    return this.#dateCreated;
  }

  set dateCreated(value: Date | undefined) {
    this.#assertUnlocked();
    this.#dateCreated = value;
  }
}

export { Node, lock, unlock };
