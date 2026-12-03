type Editable<T> = T & {
  /** Commits all changes in the overlay to the committed version and returns the committed object. */
  commit(): T;
  /** Discards all changes in the overlay and returns the committed object. */
  rollback(): T;
};

type VersionableState = {
  /** Custom properties (properties outside of declared members) of the committed version. */
  readonly customProperties: Map<string | symbol, unknown>;
  /** Keys deleted in the editing version. */
  readonly deletions: Set<string | symbol>;
  editable: object | undefined;
  editing: boolean;
  /** Changes made in the editing version. */
  readonly overlay: Map<string | symbol, unknown>;
  readonly proxy: object;
  readonly target: object;
};

function assertNotProtected(key: string | symbol): void {
  if (key === 'edit') {
    throw new TypeError('edit() cannot be modified.');
  }
}

function findPropertyDescriptor(target: object | null, key: string | symbol): PropertyDescriptor | undefined {
  for (; target; target = Reflect.getPrototypeOf(target)) {
    const descriptor = Reflect.getOwnPropertyDescriptor(target, key);

    if (descriptor) {
      return descriptor;
    }
  }

  return undefined;
}

function hasOwnCommitted({ customProperties, target }: VersionableState, key: string | symbol): boolean {
  return Object.prototype.hasOwnProperty.call(target, key) || customProperties.has(key);
}

function ownKeysCommitted({ customProperties, target }: VersionableState): (string | symbol)[] {
  const keys = new Set<string | symbol>(Reflect.ownKeys(target));

  for (const key of customProperties.keys()) {
    keys.add(key);
  }

  return Array.from(keys);
}

function getOwnPropertyDescriptorCommitted(
  { customProperties, target }: VersionableState,
  key: string | symbol
): PropertyDescriptor | undefined {
  const descriptor = Reflect.getOwnPropertyDescriptor(target, key);

  if (descriptor) {
    return descriptor;
  }

  if (customProperties.has(key)) {
    return { configurable: true, enumerable: true, value: customProperties.get(key), writable: true };
  }

  return undefined;
}

function assertNotEditing(state: VersionableState, action: string): void {
  if (state.editing) {
    throw new TypeError(
      `Cannot ${action} on a versionable object while it is being edited, use the editable object returned by edit() instead.`
    );
  }
}

function assertEditing(state: VersionableState): void {
  if (!state.editing) {
    throw new TypeError('The editable object can only be used between edit() and commit()/rollback().');
  }
}

function rollback(state: VersionableState): object {
  assertEditing(state);

  state.deletions.clear();
  state.overlay.clear();
  state.editing = false;

  return state.proxy;
}

function commit(state: VersionableState): object {
  assertEditing(state);

  const { customProperties, deletions, overlay, target } = state;

  for (const key of deletions) {
    if (Object.prototype.hasOwnProperty.call(target, key)) {
      Reflect.deleteProperty(target, key);
    } else {
      customProperties.delete(key);
    }
  }

  for (const [key, value] of overlay) {
    if (Reflect.has(target, key)) {
      Reflect.set(target, key, value);
    } else {
      customProperties.set(key, value);
    }
  }

  return rollback(state);
}

function createEditable(state: VersionableState): object {
  const { customProperties, deletions, overlay, target } = state;
  const commitFn = () => commit(state);
  const rollbackFn = () => rollback(state);

  // The editable object is backed by an empty object, all reads and writes are routed to the overlay or the committed version.
  return new Proxy(Object.create(null), {
    defineProperty(_, key, descriptor) {
      assertEditing(state);
      assertNotProtected(key);

      if ('get' in descriptor || 'set' in descriptor) {
        throw new TypeError('Accessor property cannot be defined on an editable object.');
      }

      deletions.delete(key);
      overlay.set(key, descriptor.value);

      return true;
    },
    deleteProperty(_, key) {
      assertEditing(state);
      assertNotProtected(key);

      overlay.delete(key);
      hasOwnCommitted(state, key) && deletions.add(key);

      return true;
    },
    get(_, key, receiver) {
      assertEditing(state);

      if (key === 'commit') {
        return commitFn;
      } else if (key === 'rollback') {
        return rollbackFn;
      } else if (deletions.has(key)) {
        return Reflect.get(Reflect.getPrototypeOf(target) || {}, key, receiver);
      } else if (overlay.has(key)) {
        return overlay.get(key);
      } else if (Reflect.has(target, key)) {
        // Getters will be called with the editable object as "this", so they will see dirty values.
        return Reflect.get(target, key, receiver);
      }

      return customProperties.get(key);
    },
    getOwnPropertyDescriptor(_, key) {
      assertEditing(state);

      if (deletions.has(key)) {
        return undefined;
      } else if (overlay.has(key)) {
        return { configurable: true, enumerable: true, value: overlay.get(key), writable: true };
      }

      const descriptor = getOwnPropertyDescriptorCommitted(state, key);

      // Proxy invariant: properties which do not exist on the backing object must be reported as configurable.
      return descriptor && { ...descriptor, configurable: true };
    },
    getPrototypeOf() {
      return Reflect.getPrototypeOf(target);
    },
    has(_, key) {
      assertEditing(state);

      if (key === 'commit' || key === 'rollback' || overlay.has(key)) {
        return true;
      } else if (deletions.has(key)) {
        return Reflect.has(Reflect.getPrototypeOf(target) || {}, key);
      }

      return Reflect.has(target, key) || customProperties.has(key);
    },
    ownKeys() {
      assertEditing(state);

      const keys = new Set(ownKeysCommitted(state).filter(key => !deletions.has(key)));

      for (const key of overlay.keys()) {
        keys.add(key);
      }

      return Array.from(keys);
    },
    preventExtensions() {
      return false;
    },
    set(_, key, value, receiver) {
      assertEditing(state);
      assertNotProtected(key);

      const descriptor = deletions.has(key)
        ? findPropertyDescriptor(Reflect.getPrototypeOf(target), key)
        : overlay.has(key)
          ? undefined
          : findPropertyDescriptor(target, key);

      if (descriptor) {
        if (descriptor.get || descriptor.set) {
          if (!descriptor.set) {
            return false;
          }

          // Setters will be called with the editable object as "this", so they will write to the overlay.
          descriptor.set.call(receiver, value);

          return true;
        } else if (!descriptor.writable) {
          return false;
        }
      }

      deletions.delete(key);
      overlay.set(key, value);

      return true;
    },
    setPrototypeOf() {
      return false;
    }
  });
}

/**
 * Versionable object with 2 versions: committed and editing.
 *
 * - Reading from the versionable object always returns the committed version (clean read).
 * - `edit()` returns an editable object, changes made to it are saved to an overlay and are only visible through the
 *   editable object (dirty read). The versionable object is not cloned.
 * - `commit()` applies the overlay to the committed version, every existing reference to the versionable object will
 *   see the changes. It returns the versionable object.
 * - `rollback()` discards the overlay and returns the versionable object.
 * - Properties outside of declared members (custom properties) are saved in a hash map.
 * - While editing, the versionable object is read-only.
 * - `edit()` cannot be modified, overridden, or deleted.
 *
 * Limitations:
 *
 * - Changes are shallow, nested objects are not versioned.
 * - Private members (`#member`) are not accessible through the editable object.
 */
class Versionable {
  static {
    Object.defineProperty(this.prototype, 'edit', { configurable: false, writable: false });
  }

  readonly #state: VersionableState;

  constructor() {
    if (Reflect.get(this, 'edit') !== Versionable.prototype.edit) {
      throw new TypeError('edit() cannot be overridden.');
    }

    const customProperties = new Map<string | symbol, unknown>();
    const edit = () => this.edit();
    const proxy: Versionable = new Proxy(this, {
      defineProperty(target, key, descriptor) {
        assertNotProtected(key);
        assertNotEditing(state, 'define property');

        customProperties.delete(key);

        return Reflect.defineProperty(target, key, descriptor);
      },
      deleteProperty(target, key) {
        assertNotProtected(key);
        assertNotEditing(state, 'delete property');

        if (Object.prototype.hasOwnProperty.call(target, key)) {
          return Reflect.deleteProperty(target, key);
        }

        customProperties.delete(key);

        return true;
      },
      get(target, key, receiver) {
        if (key === 'edit') {
          // "this" in prototype methods is the proxy, which does not have private members, route edit() to the target.
          return edit;
        }

        return Reflect.has(target, key) ? Reflect.get(target, key, receiver) : customProperties.get(key);
      },
      getOwnPropertyDescriptor(_, key) {
        return getOwnPropertyDescriptorCommitted(state, key);
      },
      has(target, key) {
        return Reflect.has(target, key) || customProperties.has(key);
      },
      ownKeys() {
        return ownKeysCommitted(state);
      },
      set(target, key, value, receiver) {
        assertNotProtected(key);
        assertNotEditing(state, 'set property');

        if (Reflect.has(target, key)) {
          return Reflect.set(target, key, value, receiver);
        }

        customProperties.set(key, value);

        return true;
      }
    });

    const state: VersionableState = (this.#state = {
      customProperties,
      deletions: new Set(),
      editable: undefined,
      editing: false,
      overlay: new Map(),
      proxy,
      target: this
    });

    return proxy;
  }

  /**
   * Starts editing and returns an editable object.
   *
   * Changes made to the editable object are saved to an overlay until `commit()` or `rollback()` is called.
   */
  edit(): Editable<this> {
    if (!(#state in this)) {
      throw new TypeError('edit() must be called on a versionable object.');
    }

    const state = this.#state;

    if (state.editing) {
      throw new TypeError('The versionable object is already being edited.');
    }

    state.editing = true;

    // The editable object is reused across edits to avoid creating a new object every time.
    return (state.editable ||= createEditable(state)) as Editable<this>;
  }
}

export { Versionable, type Editable };
