import { createUndoableArray, createUndoableMap, type UndoableArray } from '@compulim/undoability';
import { nodeIdentifierSchema, type NodeIdentifier } from './schema/NodeIdentifier';
import type { NodeIdentifierSet } from './NodeIdentifierSet';
import { parse } from 'valibot';

type CustomPropertyValue = boolean | number | string;

let _update: (updater: () => void) => void;

function update(node: Node, updater: () => void): void {
  // Call node.#update(), this is a friend (module only, not exported) member.
  _update.call(node, updater);
}

class Node {
  constructor(id: NodeIdentifier) {
    // This is like the `Undoable` object, except for those members defined.
    // Try to use more parts from `Undoable` instead of copy.
    // Mind about performance and readability.

    this.#atId = parse(nodeIdentifierSchema, id);
  }

  static {
    _update = Node.prototype.#update;
  }

  #isUpdating: boolean = false;

  #update(updater: () => void): (mode: 'checkpoint' | 'restore') => void {
    if (this.#isUpdating) {
      throw new Error('Cannot call update() in another update()');
    }

    this.#isUpdating = true;

    try {
      updater();
    } finally {
      this.#isUpdating = false;
    }

    // Do some assertions here:
    // 1. @type must have at least 1 element
    // 2. All custom property values is array, contain primitives (don't trust TypeScript) and must not have holes (JSON serializable)

    // When updater() throw, we keep everything as-is.
    // Graph later should call checkpoint()/restore() to restore everything.

    return mode => {
      if (mode === 'checkpoint') {
        // Checkpoint every custom properties, or properties modified.
      } else {
        mode satisfies 'restore';
        // Restore every custom properties, or properties modified.
      }
    };
  }

  // Generally, there are few properties and all of them follow the same principle:
  // - Getter will get the value (mostly container like Array or Set, rarely plain values but exists in @id and temporal)
  //   - If it is a container, it follows the #assertUnlocked() rule
  // - Setter will do bulk edit by playing the changes into our container
  // - Userland mostly call getter and manipulate the container, sometimes do bulk edit via setter
  // - We may save value as `UndoableSet<string>` but expose as `Set<String>`, userland use the exposed version `Set<string>`
  //   - Modify `UndoableSet<T>` so it has an exposed version that is actually trim down of `UndoableSet<T>` back to `Set<T>` by removing checkpoint()/restore() function
  // - Do not allow editing outside of #update(), so outside of Node.#update(), the object works like frozen + sealed
  // - All inputs need to be validated, do not trust TypeScript
  //
  // Standard properties:
  // - @id, required, set at constructor, constant and not modifiable
  // - @type, required, set at constructor, must contains at least 1 value
  // - isPartOf/hasPart, optional, works like Set<NodeIdentifier>
  // - identifier, optional, works like Set<string>, its value must not include @id (throw when `identifier.some(value => value === atId)`)
  // - temporal, optional, frozen `Date`
  //
  // Outside of the standard properties, other properties are custom properties (extend at userland's will), must be `CustomPropertyValue[]`.
  // The `someValue` below is an example of how it works.

  #customProperties = createUndoableMap<string, UndoableArray<CustomPropertyValue>>();

  // This is custom property (Node is expando), its value must be array of primitives.
  // The name is anything other than those standard members (isPartOf/hasPart/@id/@type, etc).
  // Probably should use UndoableArray here.

  // General idea of how userland use custom property.

  // node.someValue()?.[0] === 'Hello, World!'; // Getter

  // node.update(() => {
  //   node.someValue ?? = []; // Lazy create
  //   node.someValue.splice(0); // Clear (if needed)
  //   node.someValue[0] = 'Hello, World!'; // Or push
  // });

  // node.update(() => {
  //   node.someValue = ['Hello, World!']; // Bulk-edit
  // });

  // node.someValue = ['Hello, World!']; // Will throw because edit outside of #update()

  get someValue(): CustomPropertyValue[] | undefined {
    // This should be any property name other than those members defined in Node class.
    return this.#customProperties.get('someValue');

    // Userland may get the value and update it. If it is outside of #update(), it should throw immediately.
    // We should try not to modify UndoableArray or UndoableXXX, but put a new layer of class extending them, and freeze/unfreeze it in that layer.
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
    // isPartOf.add/delete/etc obeys the #update. We may need to modify NodeIdentifierSet to do this.
    // NodeIdentifierSet is our stuff, okay to add/remove features.
    // UndoableXXX is not our stuff, don't add/remove features, otherwise, prompt me.

    return this.#isPartOf;

    // General usage of isPartOf, same as custom properties but NodeIdentifierSet.

    // node.update(() => {
    //   node.isPartOf ?? = new Set<NodeIdentifier>(); // Lazy create
    //   node.isPartOf.add('_:message-1'); // Update
    // });

    // node.update(() => {
    //   node.isPartOf = new Set(['_:message-1']); // Bulk-edit
    // });
  }

  set isPartOf(value: Set<NodeIdentifier> | undefined): void {
    this.#assertUnlocked();

    if (this.#isPartOf) {
      // Make a cheaper version of bulk-edit that don't clear, but add/remove as needed.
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

  #temporal: Date | undefined;

  get temporal(): Date | undefined {
    return this.#temporal;
  }

  set temporal(value: Date | undefined) {
    this.#assertUnlocked();
    this.#temporal = value; // Need to save the previous "temporal" value to checkpoint/restore.
  }
}

export { Node, update };
