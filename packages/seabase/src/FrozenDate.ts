type Method = (...args: unknown[]) => unknown;

function throwFrozenDate(): never {
  throw new TypeError('Date is frozen and cannot be modified, create a new Date instead');
}

/**
 * Immutable `Date`.
 *
 * The instance does not hold the internal date value, it is kept in a private `Date` and all methods are delegated to it.
 * Thus, modifiers cannot be applied even via `Date.prototype`, e.g. `Date.prototype.setTime.call(frozenDate, 0)` throws.
 */
class FrozenDate {
  #date: Date;

  constructor(time: number) {
    const date = new Date(time);

    if (isNaN(date.getTime())) {
      throw new RangeError('Invalid time value');
    }

    this.#date = date;

    Object.freeze(this);
  }

  static isFrozenDate(value: unknown): value is Date {
    return typeof value === 'object' && value !== null && #date in value;
  }

  static {
    const { prototype } = FrozenDate;

    // So `instanceof Date` is true.
    Object.setPrototypeOf(prototype, Date.prototype);

    for (const key of Reflect.ownKeys(Date.prototype)) {
      const method = (Date.prototype as unknown as Record<PropertyKey, unknown>)[key];

      if (key === 'constructor' || typeof method !== 'function') {
        continue;
      }

      if (typeof key === 'string' && key.startsWith('set')) {
        Object.defineProperty(prototype, key, { value: throwFrozenDate });
      } else {
        // Computed key keeps the name of the method, e.g. `getTime.name === "getTime"`.
        const delegates: Record<PropertyKey, Method> = {
          [key](this: FrozenDate, ...args: unknown[]): unknown {
            return (method as Method).apply(this.#date, args);
          }
        };

        Object.defineProperty(prototype, key, { value: delegates[key] });
      }
    }

    Object.defineProperties(prototype, {
      // So `Object.prototype.toString.call(frozenDate)` returns "[object Date]".
      [Symbol.toStringTag]: { value: 'Date' },
      // So Node.js `util.inspect()` and `console.log()` print it as a date.
      [Symbol.for('nodejs.util.inspect.custom')]: {
        value(
          this: FrozenDate,
          _depth: number,
          options: unknown,
          inspect: (value: unknown, options: unknown) => string
        ) {
          return inspect(this.#date, options);
        }
      }
    });

    Object.freeze(prototype);
    Object.freeze(FrozenDate);
  }
}

/** Creates an immutable `Date`. */
function createFrozenDate(time: number): Date {
  // FrozenDate is structurally a Date, all methods of Date are delegated.
  return new FrozenDate(time) as unknown as Date;
}

const { isFrozenDate } = FrozenDate;

export { createFrozenDate, isFrozenDate };
