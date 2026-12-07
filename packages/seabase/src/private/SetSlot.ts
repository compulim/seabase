import { replaceSetValues } from './replaceValues.ts';

type SetSlotInit<S extends Set<unknown>> = {
  /** Saves changes of the set made since the last checkpoint. */
  readonly checkpoint: (set: S) => unknown;
  /** Creates the set, for required property, it is called once when the slot is constructed. */
  readonly create: () => S;
  /** Returns `true` if the owner is locked. */
  readonly isLocked: () => boolean;
  /** Name of the property, for error messages. */
  readonly name: string;
  /** Required property is always reported as present, even if it is empty. */
  readonly required?: boolean | undefined;
  /** Discards changes of the set made since the last checkpoint. */
  readonly restore: (set: S) => unknown;
};

/**
 * Holds a set-typed property of a node, shared by "@type", "identifier", "hasPart", and "isPartOf".
 *
 * - The set is created lazily, optional property is reported as absent when its set is empty and the owner is locked
 * - While the owner is unlocked, the set is always available, so it can be modified in-place
 * - Bulk edit (i.e. setter) replaces values of the set in-place, the set instance is never replaced
 *
 * The owner is responsible for asserting it is unlocked before calling `replace()`.
 */
class SetSlot<S extends Set<unknown>> {
  constructor(init: SetSlotInit<S>) {
    this.#init = init;
    init.required && (this.#set = init.create());
  }

  #init: SetSlotInit<S>;
  #set: S | undefined;

  /** The set, without creating it. */
  get set(): S | undefined {
    return this.#set;
  }

  /** Returns the set as exposed by the property getter. */
  get(): S | undefined {
    if (!this.#init.isLocked()) {
      return this.getOrCreate();
    }

    return this.has() ? this.#set : undefined;
  }

  getOrCreate(): S {
    return (this.#set ??= this.#init.create());
  }

  /** Returns `true` if the property should be reported as present. */
  has(): boolean {
    return !!this.#init.required || !!this.#set?.size;
  }

  /** Bulk replaces values of the set, as exposed by the property setter. */
  replace(value: unknown): void {
    replaceSetValues(this.getOrCreate(), value, this.#init.name);
  }

  checkpoint(): void {
    this.#set && this.#init.checkpoint(this.#set);
  }

  restore(): void {
    this.#set && this.#init.restore(this.#set);
  }
}

export { SetSlot, type SetSlotInit };
