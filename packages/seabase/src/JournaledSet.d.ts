/** Net changes made by userland to a `JournaledSet` during a recording session. */
type JournaledSetChanges<T> = {
    /** Values which were not in the set when recording started. */
    readonly added: ReadonlySet<T>;
    /** Values which were in the set when recording started. */
    readonly removed: ReadonlySet<T>;
};
/** Throws if the value is not valid for the set. */
type AssertValue = (value: unknown) => void;
/** Prevents userland from constructing the set via `set.constructor`. */
declare const CONSTRUCT_TOKEN: unique symbol;
/**
 * Trusted `Set` with journaled changes, internal to the graph, e.g. "@type", "hasPart", "isPartOf", and "identifier" of a node.
 *
 * - Userland should treat it as a `Set`, values are stored in the native internal slot
 * - `add()` by userland validates the argument via the validator passed on creation
 * - Userland can only modify the set while changes are being recorded, e.g. inside an updater of the node owning the set
 * - Changes are journaled lazily (no allocation until the first change), checkpoint is O(1), restore is O(changes)
 * - Calling `Set.prototype.add/delete/clear` directly on the set bypasses change tracking and is not supported
 */
declare class JournaledSet<T> extends Set<T> {
    #private;
    constructor(token: typeof CONSTRUCT_TOKEN, values?: Iterable<T> | undefined, assertValue?: AssertValue);
    add(value: T): this;
    clear(): void;
    delete(value: T): boolean;
}
declare const add: <T>(set: JournaledSet<T>, value: T) => boolean, checkpoint: (set: JournaledSet<unknown>) => void, create: <T>(values?: Iterable<NoInfer<T>> | undefined, assertValue?: AssertValue | undefined) => JournaledSet<T>, deleteValue: <T>(set: JournaledSet<T>, value: T) => boolean, isJournaledSet: (value: unknown) => value is JournaledSet<unknown>, recordChanges: <T>(set: JournaledSet<T>) => () => JournaledSetChanges<T>, restore: (set: JournaledSet<unknown>) => void;
export { add, checkpoint, create, deleteValue as delete, isJournaledSet, recordChanges, restore, type JournaledSet, type JournaledSetChanges };
