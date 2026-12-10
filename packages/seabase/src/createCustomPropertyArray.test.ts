import { Symbol as UndoableSymbol } from '@compulim/undoability';
import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createCustomPropertyArray, type CustomPropertyValue } from './createCustomPropertyArray.ts';

const facility = { afterEach, beforeEach, describe, it };

type Subject = ReturnType<typeof createCustomPropertyArray> & {
  /** Number of times `onWrite()` is called. */
  writeCount: number;
  writable: boolean;
};

type Operation = (array: CustomPropertyValue[]) => unknown;

const INITIAL_VALUES: readonly CustomPropertyValue[] = Object.freeze(['a', 'b', 'c']);

function createSubject(values: readonly CustomPropertyValue[] = INITIAL_VALUES): Subject {
  const subject: Subject = {
    ...createCustomPropertyArray('name', values, () => {
      subject.writeCount++;

      if (!subject.writable) {
        throw new Error('Not writable');
      }
    }),
    writable: true,
    writeCount: 0
  };

  return subject;
}

function captureError(fn: () => void): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }

  return undefined;
}

/** Runs the operation on a plain array, returns the result and the array afterward. */
function runNatively(operation: Operation, values: readonly CustomPropertyValue[] = INITIAL_VALUES) {
  const array = [...values];

  return { array, result: operation(array) };
}

/** Asserts the array is the same as the expected array, including length and own keys (i.e. no holes). */
function expectSameAsArray(actual: readonly unknown[], expected: readonly unknown[]): void {
  expect(Array.isArray(actual)).toBe(true);
  expect(actual).toHaveLength(expected.length);
  expect(Reflect.ownKeys(actual)).toEqual(Reflect.ownKeys(expected));
  expect([...actual]).toEqual([...expected]);
}

const VALID_OPERATIONS: readonly (readonly [string, Operation])[] = Object.freeze([
  ['copyWithin(0, 1)', array => array.copyWithin(0, 1)],
  ['fill("x")', array => array.fill('x')],
  ['fill(1, 1, 2)', array => array.fill(1, 1, 2)],
  ['pop()', array => array.pop()],
  ['push("d", 1, true, Infinity, -0)', array => array.push('d', 1, true, Infinity, -0)],
  ['push()', array => array.push()],
  ['reverse()', array => array.reverse()],
  ['shift()', array => array.shift()],
  ['sort()', array => array.sort()],
  ['sort() with comparator', array => array.sort((x, y) => String(y).localeCompare(String(x)))],
  ['splice()', array => array.splice(0)],
  ['splice(1)', array => array.splice(1)],
  ['splice(1, 1)', array => array.splice(1, 1)],
  ['splice(1, 1, "x", "y")', array => array.splice(1, 1, 'x', 'y')],
  ['splice(0, 0)', array => array.splice(0, 0)],
  ['splice(-1, 1, false)', array => array.splice(-1, 1, false)],
  ['unshift("z", 0)', array => array.unshift('z', 0)],
  ['setting an existing element', array => (array[0] = 'x')],
  ['setting an element at length', array => (array[3] = 'd')],
  ['setting "length" to shrink', array => (array.length = 1)],
  ['setting "length" to 0', array => (array.length = 0)],
  ['setting "length" to the same', array => (array.length = 3)],
  ['deleting an element beyond length', array => delete array[5]],
  ['defining an existing element', array => Object.defineProperty(array, 0, { value: 'x' })],
  ['defining an element at length', array => Object.defineProperty(array, 3, { value: 'd' })],
  ['defining "length" to shrink', array => Object.defineProperty(array, 'length', { value: 2 })],
  ['Object.assign()', array => Object.assign(array, ['x', 'y'])]
]);

scenario(
  'createCustomPropertyArray() with valid operations',
  bdd => {
    bdd
      .given('an array of "a", "b", "c"', () => createSubject())

      .when.oneOf(
        VALID_OPERATIONS.map(([name, operation]) => [
          name,
          ({ exposed }) => ({ expected: runNatively(operation), result: operation(exposed) })
        ])
      )

      .then('should return the same result as a plain array', ({ exposed }, { expected, result }) =>
        expect(result === exposed ? expected.array : result).toEqual(expected.result)
      )
      .and('should modify the same as a plain array', ({ exposed }, { expected }) =>
        expectSameAsArray(exposed, expected.array)
      )
      .and('should modify the internal array', ({ array }, { expected }) => expectSameAsArray(array, expected.array))
      .and('should call onWrite()', subject => expect(subject.writeCount).toBeGreaterThan(0))

      .when('the internal array is restored', ({ array, exposed }) => {
        array[UndoableSymbol.restore]();

        return exposed;
      })

      .then('should undo the operation', (_, exposed) => expectSameAsArray(exposed, INITIAL_VALUES));
  },
  facility
);

scenario(
  'createCustomPropertyArray() with invalid operations',
  bdd => {
    bdd
      .given('an array of "a", "b", "c"', () => createSubject())

      .when.oneOf<{ error: unknown; errorType: typeof Error }>([
        [
          'push() with an object',
          ({ exposed }) => ({ error: captureError(() => exposed.push('d', {} as string)), errorType: TypeError })
        ],
        ['push() with NaN', ({ exposed }) => ({ error: captureError(() => exposed.push(NaN)), errorType: TypeError })],
        [
          'unshift() with null',
          ({ exposed }) => ({
            error: captureError(() => exposed.unshift('z', null as unknown as string)),
            errorType: TypeError
          })
        ],
        [
          'splice() with an object',
          ({ exposed }) => ({
            error: captureError(() => exposed.splice(0, 1, 'x', {} as string)),
            errorType: TypeError
          })
        ],
        [
          'fill() with an object',
          ({ exposed }) => ({ error: captureError(() => exposed.fill({} as string)), errorType: TypeError })
        ],
        [
          'sort() with a throwing comparator',
          ({ exposed }) => ({
            error: captureError(() =>
              exposed.sort(() => {
                throw new Error('Artificial');
              })
            ),
            errorType: Error
          })
        ],
        [
          'setting an element with an object',
          ({ exposed }) => ({ error: captureError(() => (exposed[0] = {} as string)), errorType: TypeError })
        ],
        [
          'setting an element with a symbol',
          ({ exposed }) => ({
            error: captureError(() => (exposed[0] = Symbol() as unknown as string)),
            errorType: TypeError
          })
        ],
        [
          'setting "length" to -1',
          ({ exposed }) => ({ error: captureError(() => (exposed.length = -1)), errorType: RangeError })
        ],
        [
          'setting a non-index property',
          ({ exposed }) => ({
            error: captureError(() => ((exposed as unknown as Record<string, unknown>)['foo'] = 'x')),
            errorType: TypeError
          })
        ],
        [
          'defining an element with an object',
          ({ exposed }) => ({
            error: captureError(() => Object.defineProperty(exposed, 0, { value: {} })),
            errorType: TypeError
          })
        ],
        [
          'defining an element as accessor',
          ({ exposed }) => ({
            error: captureError(() => Object.defineProperty(exposed, 0, { get: () => 'x' })),
            errorType: TypeError
          })
        ],
        [
          'preventing extensions',
          ({ exposed }) => ({ error: captureError(() => Object.preventExtensions(exposed)), errorType: TypeError })
        ],
        [
          'setting prototype',
          ({ exposed }) => ({ error: captureError(() => Object.setPrototypeOf(exposed, null)), errorType: TypeError })
        ]
      ])

      .then('should throw', (_, { error, errorType }) => expect(error).toBeInstanceOf(errorType))
      .and('should not modify the array', ({ exposed }) => expectSameAsArray(exposed, INITIAL_VALUES))
      .and('should not modify the internal array', ({ array }) => expectSameAsArray(array, INITIAL_VALUES))
      .and('should have nothing to restore', ({ array }) => expect(array[UndoableSymbol.restore]()).toBe(false));
  },
  facility
);

scenario(
  'createCustomPropertyArray() error messages',
  bdd => {
    bdd
      .given('an array of "a", "b", "c"', () => createSubject())

      .when.oneOf([
        ['push() with an object', ({ exposed }) => captureError(() => exposed.push({} as string))],
        ['setting an element with an object', ({ exposed }) => captureError(() => (exposed[0] = {} as string))],
        [
          'defining an element with an object',
          ({ exposed }) => captureError(() => Object.defineProperty(exposed, 0, { value: {} }))
        ]
      ])

      .then('should mention the key', (_, error) =>
        expect(error).toHaveProperty('message', expect.stringContaining('"name"'))
      );
  },
  facility
);

scenario(
  'createCustomPropertyArray() not writable',
  bdd => {
    bdd
      .given('a read-only array of "a", "b", "c"', () => {
        const subject = createSubject();

        subject.writable = false;

        return subject;
      })

      .when.oneOf(
        VALID_OPERATIONS.map(([name, operation]) => [name, ({ exposed }) => captureError(() => operation(exposed))])
      )

      .then('should throw the error from onWrite()', (_, error) =>
        expect(error).toHaveProperty('message', 'Not writable')
      )
      .and('should not modify the array', ({ exposed }) => expectSameAsArray(exposed, INITIAL_VALUES))

      .when('pop() is called on an empty array', () => {
        const subject = createSubject([]);

        subject.writable = false;

        return captureError(() => subject.exposed.pop());
      })

      .then('should throw the error from onWrite()', (_, error) =>
        expect(error).toHaveProperty('message', 'Not writable')
      );
  },
  facility
);

scenario(
  'createCustomPropertyArray() onWrite() is called before validation',
  bdd => {
    bdd
      .given('an array of "a", "b", "c"', () => createSubject())

      .when.oneOf([
        ['push() is called once', ({ exposed }) => exposed.push('d', 'e', 'f')],
        ['splice() is called once', ({ exposed }) => exposed.splice(0, 2, 'x')],
        ['an invalid element is pushed', ({ exposed }) => captureError(() => exposed.push({} as string))]
      ])

      .then('should call onWrite() once', subject => expect(subject.writeCount).toBe(1));
  },
  facility
);

scenario(
  'createCustomPropertyArray() reads',
  bdd => {
    bdd
      .given('an array of "a", "b", "c"', () => createSubject())

      .when('it is read', () => {})

      .then('should be an array', ({ exposed }) => {
        expect(Array.isArray(exposed)).toBe(true);
        expect(exposed).toBeInstanceOf(Array);
        expect(Object.prototype.toString.call(exposed)).toBe('[object Array]');
      })
      .and('should read as an array', ({ exposed }) => {
        expect(exposed[0]).toBe('a');
        expect(exposed).toHaveLength(3);
        expect([...exposed]).toEqual(['a', 'b', 'c']);
        expect(Object.keys(exposed)).toEqual(['0', '1', '2']);
        expect(JSON.stringify(exposed)).toBe('["a","b","c"]');
        expect(exposed.includes('b')).toBe(true);
        expect(exposed.indexOf('c')).toBe(2);
        expect(exposed.join()).toBe('a,b,c');
      })
      .and('should return plain arrays from non-mutating methods', ({ exposed }) => {
        const mapped = exposed.map(value => value);

        mapped.push({} as string);

        expect(mapped).toEqual(['a', 'b', 'c', {}]);
        expect(exposed.slice(1)).toEqual(['b', 'c']);
        expect(exposed.toSorted()).toEqual(['a', 'b', 'c']);
      })
      .and('should not call onWrite()', subject => expect(subject.writeCount).toBe(0))
      .and('should return the same mutator every time', ({ exposed }) => {
        expect(exposed.push).toBe(exposed.push);
        expect(exposed.push).toBe(createSubject().exposed.push);
      })
      .and('should have the same name and length as native mutators', ({ exposed }) => {
        expect(exposed.push).toHaveProperty('name', 'push');
        expect(exposed.splice).toHaveProperty('length', Array.prototype.splice.length);
      });
  },
  facility
);

scenario(
  'createCustomPropertyArray() mutators called on other objects',
  bdd => {
    bdd
      .given('an array of "a", "b", "c"', () => createSubject())

      .when.oneOf([
        [
          'push() is extracted and called on a plain array',
          ({ exposed }) => {
            const other: unknown[] = [];

            exposed.push.call(other, {} as string);

            return { other: { ...other } as object, otherExpected: { 0: {} } as object };
          }
        ],
        [
          'push() is called on an object inheriting the array',
          ({ exposed }) => {
            const other = Object.create(exposed) as CustomPropertyValue[];

            other.push('d');
            other[0] = 'x';

            return { other: { ...other } as object, otherExpected: { 0: 'x', 3: 'd', length: 4 } as object };
          }
        ]
      ])

      .then('should behave natively on the other object', (_, { other, otherExpected }) =>
        expect(other).toEqual(otherExpected)
      )
      .and('should not modify the array', ({ exposed }) => expectSameAsArray(exposed, INITIAL_VALUES))
      .and('should not call onWrite()', subject => expect(subject.writeCount).toBe(0))

      .when('push() of an array is called on another array', ({ exposed }) => {
        const other = createSubject(['x']);

        exposed.push.call(other.exposed, 'y');

        return { error: captureError(() => exposed.push.call(other.exposed, {} as string)), other };
      })

      .then('should modify the other array', (_, { other }) => expectSameAsArray(other.exposed, ['x', 'y']))
      .and('should validate the other array', (_, { error }) => expect(error).toBeInstanceOf(TypeError))
      .and('should call onWrite() of the other array', (_, { other }) => expect(other.writeCount).toBe(2))
      .and('should not modify the array', ({ exposed }) => expectSameAsArray(exposed, INITIAL_VALUES));
  },
  facility
);

scenario(
  'createCustomPropertyArray() with generic Array.prototype methods',
  bdd => {
    bdd
      .given('an array of "a", "b", "c"', () => createSubject())

      .when.oneOf(
        (
          [
            ['Array.prototype.push.call() with valid values', array => Array.prototype.push.call(array, 'd', 'e')],
            ['Array.prototype.fill.call() with valid value', array => Array.prototype.fill.call(array, 'x', 1)],
            // Natively, splice() moves elements and deletes the trailing ones before shrinking "length".
            ['Array.prototype.splice.call() deletes an element', array => Array.prototype.splice.call(array, 0, 1)]
          ] satisfies [string, Operation][]
        ).map(([name, operation]) => [
          name,
          ({ exposed }) => ({ expected: runNatively(operation), result: operation(exposed) })
        ])
      )

      .then('should return the same result as a plain array', ({ exposed }, { expected, result }) =>
        expect(result === exposed ? expected.array : result).toEqual(expected.result)
      )
      .and('should modify the array via traps', ({ exposed }, { expected }) =>
        expectSameAsArray(exposed, expected.array)
      );
  },
  facility
);

scenario(
  'createCustomPropertyArray() checkpoint and restore',
  bdd => {
    bdd
      .given('an array of "a", "b", "c" modified and checkpointed', () => {
        const subject = createSubject();

        subject.exposed.push('d');
        subject.array[UndoableSymbol.checkpoint]();

        return subject;
      })

      .when('it is modified via all kinds of operations and restored', ({ array, exposed }) => {
        exposed.splice(1, 2, 'x', 'y', 'z');
        exposed.unshift(0);
        exposed[0] = 1;
        exposed.length = 3;
        exposed.sort();
        exposed.reverse();
        captureError(() => exposed.push({} as string));

        return array[UndoableSymbol.restore]();
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should restore to the checkpoint', ({ exposed }) => expectSameAsArray(exposed, ['a', 'b', 'c', 'd']));
  },
  facility
);

/** Removes holes and `undefined` from a plain array, same as `compact()`. */
function toDense(values: readonly unknown[]): unknown[] {
  return values.filter(value => typeof value !== 'undefined');
}

const HOLEY_OPERATIONS: readonly (readonly [string, Operation])[] = Object.freeze([
  ['push(undefined)', array => array.push(undefined as unknown as string)],
  ['push("d", undefined, "e")', array => array.push('d', undefined as unknown as string, 'e')],
  ['unshift(undefined, "z")', array => array.unshift(undefined as unknown as string, 'z')],
  ['splice(1, 1, undefined)', array => array.splice(1, 1, undefined as unknown as string)],
  ['fill()', array => (array as unknown as { fill: () => unknown }).fill()],
  ['fill(undefined, 1, 2)', array => array.fill(undefined as unknown as string, 1, 2)],
  ['setting an element to undefined', array => (array[1] = undefined as unknown as string)],
  ['setting an element at length to undefined', array => (array[3] = undefined as unknown as string)],
  ['setting an element beyond length', array => (array[5] = 'f')],
  ['setting "length" to grow', array => (array.length = 10)],
  ['deleting the first element', array => delete array[0]],
  ['deleting the last element', array => delete array[2]],
  ['defining an element to undefined', array => Object.defineProperty(array, 1, { value: undefined })],
  ['defining an element at length without value', array => Object.defineProperty(array, 3, { writable: true })],
  ['defining an element beyond length', array => Object.defineProperty(array, 5, { value: 'f' })],
  ['defining "length" to grow', array => Object.defineProperty(array, 'length', { value: 10 })],
  ['Array.prototype.splice.call() inserting', array => Array.prototype.splice.call(array, 1, 0, 'x', 'y')]
]);

scenario(
  'createCustomPropertyArray() with operations which may add holes or undefined',
  bdd => {
    bdd
      .given('an array of "a", "b", "c"', () => createSubject())

      .when.oneOf(
        HOLEY_OPERATIONS.map(([name, operation]) => [
          name,
          ({ exposed }) => ({ expected: runNatively(operation), result: operation(exposed) })
        ])
      )

      .then('should return the same result as a plain array', ({ exposed }, { expected, result }) =>
        expect(result === exposed ? expected.array : result).toEqual(expected.result)
      )
      .and('should modify the same as a plain array, including holes', ({ exposed }, { expected }) =>
        expectSameAsArray(exposed, expected.array)
      )

      .when('compact() is called', ({ compact, exposed, writeCount }, { expected }) => {
        compact();

        return { exposed, expected, writeCount };
      })

      .then('should remove holes and undefined', (_, { exposed, expected }) =>
        expectSameAsArray(exposed, toDense(expected.array))
      )
      .and('should not call onWrite()', (subject, { writeCount }) => expect(subject.writeCount).toBe(writeCount))

      .when('the internal array is restored', ({ array, exposed }) => {
        array[UndoableSymbol.restore]();

        return exposed;
      })

      .then('should undo the operation and the compaction', (_, exposed) => expectSameAsArray(exposed, INITIAL_VALUES));
  },
  facility
);

scenario(
  'createCustomPropertyArray() compact() without holes',
  bdd => {
    bdd
      .given('an array of "a", "b", "c" checkpointed', () => {
        const subject = createSubject();

        subject.array[UndoableSymbol.checkpoint]();

        return subject;
      })

      .when.oneOf(
        VALID_OPERATIONS.map(([name, operation]) => [
          name,
          ({ array, compact, exposed }) => {
            operation(exposed);
            array[UndoableSymbol.checkpoint]();

            compact();

            return array[UndoableSymbol.restore]();
          }
        ])
      )

      .then('should not modify the array', (_, restored) => expect(restored).toBe(false));
  },
  facility
);

scenario(
  'createCustomPropertyArray() compact() after holes are filled',
  bdd => {
    bdd
      .given('an array of "a", "b", "c"', () => createSubject())

      .when('an element is deleted and written back', ({ compact, exposed }) => {
        delete exposed[1];
        exposed[1] = 'x';

        compact();

        return exposed;
      })

      .then('should keep the elements', (_, exposed) => expectSameAsArray(exposed, ['a', 'x', 'c']))

      .when('compact() is called again after holes are added', ({ compact, exposed }) => {
        delete exposed[0];
        compact();

        delete exposed[0];
        compact();

        return exposed;
      })

      .then('should compact every time', (_, exposed) => expectSameAsArray(exposed, ['c']));
  },
  facility
);

scenario(
  'createCustomPropertyArray() with sparse arrays',
  bdd => {
    bdd
      .given('an array of "a", "b", "c"', () => createSubject())

      .when.oneOf<readonly unknown[]>([
        [
          '"length" is set to a huge number',
          ({ exposed }) => {
            exposed.length = 4_000_000_000;

            return ['a', 'b', 'c'];
          }
        ],
        [
          'an element is set at a huge index',
          ({ exposed }) => {
            exposed[4_000_000_000] = 'x';

            return ['a', 'b', 'c', 'x'];
          }
        ],
        [
          'elements are set with many holes in between',
          ({ exposed }) => {
            // The `for` loop visits "x" before switching to property names, "y" and "z" are visited after switching.
            exposed[1_000] = 'x';
            exposed[3_000] = 'y';
            exposed[5_000] = 'z';

            return ['a', 'b', 'c', 'x', 'y', 'z'];
          }
        ],
        [
          'holes and undefined are mixed in a large array',
          ({ exposed }) => {
            exposed.length = 10_000;

            for (let index = 3; index < 10_000; index += 2) {
              exposed[index] = index % 4 === 1 ? (undefined as unknown as string) : index;
            }

            return ['a', 'b', 'c', ...Array.from({ length: 2_500 }, (_, index) => 3 + index * 4)];
          }
        ]
      ])

      .then('should compact quickly', ({ compact, exposed }, expected) => {
        const now = Date.now();

        compact();

        expect(Date.now() - now).toBeLessThan(1_000);
        expectSameAsArray(exposed, expected);
      })
      .and('should restore', ({ array, exposed }) => {
        array[UndoableSymbol.restore]();

        expectSameAsArray(exposed, INITIAL_VALUES);
      });
  },
  facility
);

scenario(
  'createCustomPropertyArray() with initial values having holes or undefined',
  bdd => {
    bdd
      .given('initial values', () => {})

      .when.oneOf<{ expected: readonly unknown[]; values: readonly CustomPropertyValue[] }>([
        [
          'having holes and undefined',
          // eslint-disable-next-line no-sparse-arrays
          () => ({ expected: ['a', 'b'], values: ['a', , undefined, 'b'] as unknown as CustomPropertyValue[] })
        ],
        [
          'having a huge length',
          () => {
            const values: CustomPropertyValue[] = ['a'];

            values[4_000_000_000] = 'b';

            return { expected: ['a', 'b'], values };
          }
        ],
        ['having only undefined', () => ({ expected: [], values: [undefined] as unknown as CustomPropertyValue[] })]
      ])

      .then('should copy without holes and undefined', (_, { expected, values }) =>
        expectSameAsArray(createSubject(values).exposed, expected)
      );
  },
  facility
);

scenario(
  'createCustomPropertyArray() mutators returning the array',
  bdd => {
    bdd
      .given('an array of "a", "b", "c"', () => createSubject())

      .when.oneOf<Operation>([
        ['copyWithin(0, 1)', (): Operation => array => array.copyWithin(0, 1)],
        ['fill("x")', (): Operation => array => array.fill('x')],
        ['reverse()', (): Operation => array => array.reverse()],
        ['sort()', (): Operation => array => array.sort()]
      ])

      .then('should return the exposed array', ({ exposed }, operation) => expect(operation(exposed)).toBe(exposed))
      .and('should validate elements pushed to the returned array', ({ exposed }, operation) => {
        expect(() => (operation(exposed) as unknown[]).push({})).toThrow(
          'Element of "name" must be a boolean, number, or string'
        );
        expect(exposed).not.toContainEqual({});
      })
      .and('should call onWrite() when writing to the returned array', (subject, operation) => {
        const returned = operation(subject.exposed) as CustomPropertyValue[];

        subject.writable = false;

        expect(() => returned.push('d')).toThrow('Not writable');
        expect(subject.exposed).toHaveLength(3);
      });
  },
  facility
);

scenario(
  'createCustomPropertyArray() with non-enumerable elements in sparse arrays',
  bdd => {
    bdd
      .given('an array of "a", "b", "c"', () => createSubject())

      .when.oneOf<{ exposed: CustomPropertyValue[]; expected: readonly CustomPropertyValue[] }>([
        [
          'initial values having a non-enumerable element after many holes',
          () => {
            const values: CustomPropertyValue[] = ['a'];

            Object.defineProperty(values, 2_000, { configurable: true, value: 'x', writable: true });

            return { exposed: createSubject(values).exposed, expected: ['a', 'x'] };
          }
        ],
        [
          'a non-enumerable element is defined after many holes',
          ({ compact, exposed }) => {
            Object.defineProperty(exposed, 2_000, { configurable: true, value: 'x', writable: true });

            compact();

            return { exposed, expected: ['a', 'b', 'c', 'x'] };
          }
        ]
      ])

      .then('should keep the non-enumerable element', (_, { exposed, expected }) =>
        expect([...exposed]).toEqual(expected)
      );
  },
  facility
);

scenario(
  'createCustomPropertyArray() wrapped by a proxy intercepting symbol lookups',
  bdd => {
    bdd
      .given('an array of "a", "b", "c" wrapped by a proxy capturing values of symbol keys', () => {
        const subject = createSubject();
        const captured: [symbol, unknown][] = [];
        const wrapper = new Proxy(subject.exposed, {
          get(target, key) {
            const value = Reflect.get(target, key, target);

            typeof key === 'symbol' && captured.push([key, value]);

            return value;
          }
        });

        return { captured, subject, wrapper };
      })

      .when('reverse() is called on the wrapper', ({ wrapper }) => wrapper.reverse())

      .then('should return the wrapper', ({ wrapper }, result) => expect(result).toBe(wrapper))
      .and('should reverse the array', ({ subject }) => expect([...subject.exposed]).toEqual(['c', 'b', 'a']))
      .and('should look up symbols', ({ captured }) => expect(captured).not.toHaveLength(0))
      .and('should not leak the internal array', ({ captured, subject }) => {
        for (const [, value] of captured) {
          expect(value).not.toBe(subject.array);
          expect(value).not.toEqual(expect.objectContaining({ array: subject.array }));
        }
      })
      .and('should validate elements pushed to the wrapper', ({ subject, wrapper }) => {
        expect(() => wrapper.push({} as string)).toThrow('Element of "name" must be a boolean, number, or string');
        expect([...subject.exposed]).toEqual(['c', 'b', 'a']);
      })
      .and('should call onWrite() when writing to the wrapper', ({ subject, wrapper }) => {
        subject.writable = false;

        expect(() => wrapper.push('d')).toThrow('Not writable');
        expect([...subject.exposed]).toEqual(['c', 'b', 'a']);
      });
  },
  facility
);
