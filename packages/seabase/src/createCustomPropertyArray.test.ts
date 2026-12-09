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
          'push() with undefined',
          ({ exposed }) => ({
            error: captureError(() => exposed.push(undefined as unknown as string)),
            errorType: TypeError
          })
        ],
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
          'fill() without value',
          ({ exposed }) => ({
            error: captureError(() => (exposed as unknown as { fill: () => void }).fill()),
            errorType: TypeError
          })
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
          'setting an element beyond length',
          ({ exposed }) => ({ error: captureError(() => (exposed[4] = 'e')), errorType: TypeError })
        ],
        [
          'setting "length" to grow',
          ({ exposed }) => ({ error: captureError(() => (exposed.length = 10)), errorType: TypeError })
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
          'deleting the first element',
          ({ exposed }) => ({ error: captureError(() => delete exposed[0]), errorType: TypeError })
        ],
        [
          'deleting the last element',
          ({ exposed }) => ({ error: captureError(() => delete exposed[2]), errorType: TypeError })
        ],
        [
          'defining an element with an object',
          ({ exposed }) => ({
            error: captureError(() => Object.defineProperty(exposed, 0, { value: {} })),
            errorType: TypeError
          })
        ],
        [
          'defining an element at length without value',
          ({ exposed }) => ({
            error: captureError(() => Object.defineProperty(exposed, 3, { writable: true })),
            errorType: TypeError
          })
        ],
        [
          'defining an element beyond length',
          ({ exposed }) => ({
            error: captureError(() => Object.defineProperty(exposed, 4, { value: 'e' })),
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
          'defining "length" to grow',
          ({ exposed }) => ({
            error: captureError(() => Object.defineProperty(exposed, 'length', { value: 10 })),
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
        ['setting an element beyond length', ({ exposed }) => captureError(() => (exposed[4] = 'e'))],
        ['setting "length" to grow', ({ exposed }) => captureError(() => (exposed.length = 10))],
        ['deleting an element', ({ exposed }) => captureError(() => delete exposed[0])]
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

      .when.oneOf<unknown>([
        [
          'Array.prototype.push.call() with valid values',
          ({ exposed }) => Array.prototype.push.call(exposed, 'd', 'e')
        ],
        ['Array.prototype.fill.call() with valid value', ({ exposed }) => Array.prototype.fill.call(exposed, 'x', 1)]
      ])

      .then('should modify the array via traps', ({ exposed }, result) =>
        expectSameAsArray(exposed, result === exposed ? ['a', 'x', 'x'] : ['a', 'b', 'c', 'd', 'e'])
      )

      // Natively, splice() moves elements and deletes the trailing ones before shrinking "length".
      .when('Array.prototype.splice.call() deletes an element', ({ exposed }) =>
        captureError(() => Array.prototype.splice.call(exposed, 0, 1))
      )

      .then('should throw as it creates holes in intermediate steps', (_, error) =>
        expect(error).toBeInstanceOf(TypeError)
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
