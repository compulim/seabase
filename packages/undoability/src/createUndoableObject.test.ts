import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createUndoableObject, type UndoableObject } from './createUndoableObject.ts';
import * as Symbol from './symbol.ts';

const facility = { afterEach, beforeEach, describe, it };

type Person = { age: number; hobby?: string; name: string };

type WithCustomProperties<T> = T & Record<string, unknown>;

type Key = string | symbol;

const symbolKey = globalThis.Symbol('symbol key');

scenario(
  'UndoableObject checkpoint/restore',
  bdd => {
    const changing = bdd
      .given('a person named John', () => ({ person: createUndoableObject<Person>({ age: 0, name: 'John' }) }))

      .when('changes are made to the undoable object', ({ person }) => {
        person.name = 'Jane';
        person.age++;
      })

      .then('the undoable object should be a plain object without prototype', ({ person }) =>
        expect(Object.getPrototypeOf(person)).toBeNull()
      )
      .and('should dirty read', ({ person }) => {
        expect(person.name).toBe('Jane');
        expect(person.age).toBe(1);
      })
      .and('should enumerate changes', ({ person }) => expect({ ...person }).toEqual({ age: 1, name: 'Jane' }));

    changing
      .when('checkpoint() is called', ({ person }) => person[Symbol.checkpoint]())

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should keep the changes', ({ person }) => {
        expect(person.name).toBe('Jane');
        expect(person.age).toBe(1);
      })

      .when('restore() is called after checkpoint', ({ person }) => person[Symbol.restore]())

      .then('should return false', (_, result) => expect(result).toBe(false))
      .and('should be no-op', ({ person }) => {
        expect(person.name).toBe('Jane');
        expect(person.age).toBe(1);
        expect({ ...person }).toEqual({ age: 1, name: 'Jane' });
      })

      .when('further changes are made and restore() is called', ({ person }) => {
        person.name = 'Joe';
        person.hobby = 'chess';

        return person[Symbol.restore]();
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should undo changes made since the last checkpoint', ({ person }) => {
        expect(person.name).toBe('Jane');
        expect(person.age).toBe(1);
        expect('hobby' in person).toBe(false);
        expect({ ...person }).toEqual({ age: 1, name: 'Jane' });
      });

    changing
      .when('restore() is called', ({ person }) => person[Symbol.restore]())

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should undo the changes', ({ person }) => {
        expect(person.name).toBe('John');
        expect(person.age).toBe(0);
      })

      .when('checkpoint() is called after restore', ({ person }) => person[Symbol.checkpoint]())

      .then('should return false', (_, result) => expect(result).toBe(false))
      .and('should keep the initial values', ({ person }) => {
        expect(person.name).toBe('John');
        expect(person.age).toBe(0);
      })
      .and('the undoable object should be still writable', ({ person }) => {
        person.name = 'Jane';

        expect(person.name).toBe('Jane');
      });

    bdd
      .given('a person named John', () => ({ person: createUndoableObject<Person>({ age: 0, name: 'John' }) }))

      .when('checkpoint() and restore() are called multiple times without changes', ({ person }) => [
        person[Symbol.checkpoint](),
        person[Symbol.checkpoint](),
        person[Symbol.restore](),
        person[Symbol.restore]()
      ])

      .then('should always return false', (_, results) => expect(results).toEqual([false, false, false, false]))
      .and('should not change anything', ({ person }) => expect({ ...person }).toEqual({ age: 0, name: 'John' }));
  },
  facility
);

scenario(
  'UndoableObject adding and deleting properties',
  bdd => {
    bdd
      .given('a person named John', () => ({ person: createUndoableObject<Person>({ age: 0, name: 'John' }) }))

      .when('a property is added', ({ person }) => {
        person.hobby = 'chess';
      })

      .then('should dirty read', ({ person }) => {
        expect(person.hobby).toBe('chess');
        expect('hobby' in person).toBe(true);
        expect(Object.keys(person)).toEqual(['age', 'name', 'hobby']);
      })

      .when('checkpoint() is called', ({ person }) => person[Symbol.checkpoint]())

      .then('should keep the property', ({ person }) => {
        expect(person.hobby).toBe('chess');
        expect('hobby' in person).toBe(true);
        expect(Object.keys(person)).toEqual(['age', 'name', 'hobby']);
        expect(JSON.parse(JSON.stringify(person))).toEqual({ age: 0, hobby: 'chess', name: 'John' });
      })

      .when('the property is deleted', ({ person }) => {
        delete person.hobby;
      })

      .then('should be deleted', ({ person }) => {
        expect(person.hobby).toBeUndefined();
        expect('hobby' in person).toBe(false);
        expect(Object.keys(person)).toEqual(['age', 'name']);
        expect(Object.getOwnPropertyDescriptor(person, 'hobby')).toBeUndefined();
      })

      .when('restore() is called', ({ person }) => person[Symbol.restore]())

      .then('should restore the deleted property', ({ person }) => {
        expect(person.hobby).toBe('chess');
        expect(Object.keys(person)).toEqual(['age', 'name', 'hobby']);
      })

      .when('the property is deleted and checkpoint() is called', ({ person }) => {
        delete person.hobby;

        return person[Symbol.checkpoint]();
      })

      .then('should be deleted', ({ person }) => {
        expect(person.hobby).toBeUndefined();
        expect('hobby' in person).toBe(false);
        expect(Object.keys(person)).toEqual(['age', 'name']);
      })

      .when('restore() is called after checkpoint', ({ person }) => person[Symbol.restore]())

      .then('should not restore the deleted property', ({ person }) => expect('hobby' in person).toBe(false));

    bdd
      .given('a person named John', () => ({ person: createUndoableObject<Person>({ age: 0, name: 'John' }) }))

      .when('a property is added then deleted', ({ person }) => {
        person.hobby = 'chess';
        delete person.hobby;

        return person[Symbol.checkpoint]();
      })

      .then('should not add the property', ({ person }) => expect('hobby' in person).toBe(false));

    bdd
      .given('a person named John', () => ({
        person: createUndoableObject<Person>({ age: 0, name: 'John' }) as Partial<UndoableObject<Person>>
      }))

      .when('a property is deleted then set again', ({ person }) => {
        delete person.name;
        person.name = 'Jane';

        return (person as UndoableObject<Person>)[Symbol.checkpoint]();
      })

      .then('should keep the new value', ({ person }) => {
        expect(person.name).toBe('Jane');
        expect(Object.keys(person)).toEqual(['age', 'name']);
      });

    bdd
      .given('an undoable object with string keys', () => ({
        undoable: createUndoableObject<Record<Key, unknown>>({ name: 'John', 2: 'two' })
      }))

      .when('integer-like, string and symbol keys are added', ({ undoable }) => {
        undoable[symbolKey] = 'symbol';
        undoable['hobby'] = 'chess';
        undoable['10'] = 'ten';
        undoable['0'] = 'first';

        return Reflect.ownKeys(undoable);
      })

      .then('should enumerate in the same order as an ordinary object', (_, keys) =>
        expect(keys).toEqual(['0', '2', '10', 'name', 'hobby', symbolKey])
      )
      .and('should enumerate in the same order after checkpoint', ({ undoable }, keys) => {
        undoable[Symbol.checkpoint]();

        expect(Reflect.ownKeys(undoable)).toEqual(keys);
        expect(JSON.stringify(undoable)).toBe('{"0":"first","2":"two","10":"ten","name":"John","hobby":"chess"}');
      });

    bdd
      .given('an undoable object with keys "a", "b", "c"', () => ({
        undoable: createUndoableObject<Record<string, unknown>>({ a: 1, b: 2, c: 3 })
      }))

      .when('"b" is deleted then added again', ({ undoable }) => {
        delete undoable['b'];
        undoable['b'] = 4;

        return Object.keys(undoable);
      })

      .then('should move to the end, same as an ordinary object', (_, keys) => expect(keys).toEqual(['a', 'c', 'b']))
      .and('should enumerate in the same order after checkpoint', ({ undoable }, keys) => {
        expect(undoable[Symbol.checkpoint]()).toBe(true);
        expect(Object.keys(undoable)).toEqual(keys);
      });

    bdd
      .given('an undoable object with keys "a", "b", "c" and a symbol', () => ({
        undoable: createUndoableObject<Record<Key, unknown>>({ a: 1, b: 2, c: 3, [symbolKey]: 'symbol' })
      }))

      .when('keys are added, changed, deleted, re-added, then restore() is called', ({ undoable }) => {
        undoable['d'] = 5;
        undoable['c'] = 6;
        delete undoable['a'];
        delete undoable[symbolKey];
        undoable['e'] = 7;
        undoable['a'] = 8;
        delete undoable['b'];
        undoable[symbolKey] = 'changed';

        return undoable[Symbol.restore]();
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should restore keys in the original order', ({ undoable }) =>
        expect(Reflect.ownKeys(undoable)).toEqual(['a', 'b', 'c', symbolKey])
      )
      .and('should restore values', ({ undoable }) =>
        expect({ ...undoable }).toEqual({ a: 1, b: 2, c: 3, [symbolKey]: 'symbol' })
      )

      .when('a key is deleted and re-added again after restore, then restore() is called', ({ undoable }) => {
        delete undoable['b'];
        undoable['b'] = 9;

        return undoable[Symbol.restore]();
      })

      .then('should restore keys in the original order', ({ undoable }) =>
        expect(Reflect.ownKeys(undoable)).toEqual(['a', 'b', 'c', symbolKey])
      )
      .and('should restore values', ({ undoable }) => expect(undoable['b']).toBe(2));

    bdd
      .given('an undoable object with keys "a", "b"', () => ({
        undoable: createUndoableObject<Record<string, unknown>>({ a: 1, b: 2 })
      }))

      .when('a key is changed, deleted, re-added, checkpoint, then deleted and restore() is called', ({ undoable }) => {
        undoable['a'] = 3;
        delete undoable['a'];
        undoable['a'] = 4;
        undoable[Symbol.checkpoint]();
        delete undoable['b'];

        return undoable[Symbol.restore]();
      })

      .then('should restore keys in the checkpointed order', ({ undoable }) => {
        expect(Object.keys(undoable)).toEqual(['b', 'a']);
        expect({ ...undoable }).toEqual({ a: 4, b: 2 });
      });

    bdd
      .given('a person with a property of value undefined', () => ({
        // Partial does not add `undefined`.
        person: createUndoableObject<{ [P in keyof Person]?: Person[P] | undefined }>({ name: undefined })
      }))

      .when('enumerating the undoable object', ({ person }) => Object.keys(person))

      .then('the property should exist', ({ person }, keys) => {
        expect('name' in person).toBe(true);
        expect(keys).toEqual(['name']);
      })

      .when('setting another property to undefined', ({ person }) => {
        person.age = undefined;

        return Object.keys(person);
      })

      .then('the property should exist', ({ person }, keys) => {
        expect('age' in person).toBe(true);
        expect(keys).toEqual(['name', 'age']);
      });
  },
  facility
);

scenario(
  'UndoableObject with toJSON() declared in userland',
  bdd => {
    type SerializablePerson = Person & { toJSON(this: Person): object };

    bdd
      .given('a serializable person named John', () => ({
        person: createUndoableObject<SerializablePerson>({
          age: 0,
          name: 'John',
          toJSON() {
            return { ...this, toJSON: undefined, type: 'person' };
          }
        })
      }))

      .when('changes are made to the undoable object', ({ person }) => {
        person.name = 'Jane';
      })

      .then('toJSON() should return dirty values', ({ person }) =>
        expect(person.toJSON()).toEqual({ age: 0, name: 'Jane', type: 'person' })
      )
      .and('JSON.parse(JSON.stringify()) should equal toJSON()', ({ person }) =>
        expect(JSON.parse(JSON.stringify(person))).toEqual(person.toJSON())
      )

      .when('restore() is called', ({ person }) => person[Symbol.restore]())

      .then('JSON.parse(JSON.stringify()) should return committed values', ({ person }) =>
        expect(JSON.parse(JSON.stringify(person))).toEqual({ age: 0, name: 'John', type: 'person' })
      );
  },
  facility
);

scenario(
  'UndoableObject without reserved names',
  bdd => {
    bdd.given
      .oneOf<{ key: string; person: UndoableObject<WithCustomProperties<Person>> }>(
        ['checkpoint', 'commit', 'constructor', 'hasOwnProperty', 'prototype', 'restore', 'rollback', 'toString'].map(
          key =>
            [
              `a person and the key ${JSON.stringify(key)}`,
              () => ({ key, person: createUndoableObject<WithCustomProperties<Person>>({ age: 0, name: 'John' }) })
            ] as const
        )
      )

      .when('getting it', ({ key, person }) => person[key])

      .then('should return undefined', (_, value) => expect(value).toBeUndefined())

      .when('it is set and committed', ({ key, person }) => {
        person[key] = 'value';

        return person[Symbol.checkpoint]();
      })

      .then('should be an ordinary property', ({ key, person }) => {
        expect(person[key]).toBe('value');
        expect(Object.keys(person)).toEqual(['age', 'name', key]);
        expect(JSON.parse(JSON.stringify(person))).toEqual({ age: 0, name: 'John', [key]: 'value' });
      })
      .and('checkpoint() and restore() should still work', ({ person }) => {
        person.age = 1;

        expect(person[Symbol.restore]()).toBe(true);
        expect(person.age).toBe(0);

        person.age = 2;

        expect(person[Symbol.checkpoint]()).toBe(true);
        expect(person.age).toBe(2);
      });
  },
  facility
);

scenario(
  'UndoableObject with dangerous names',
  bdd => {
    bdd
      .given('a person named John', () => ({
        person: createUndoableObject<WithCustomProperties<Person>>({ age: 0, name: 'John' })
      }))

      .when.oneOf<() => void>([
        [
          'setting "__proto__"',
          ({ person }) =>
            () => {
              person['__proto__'] = { polluted: true };
            }
        ],
        [
          'defining "__proto__"',
          ({ person }) =>
            () =>
              Object.defineProperty(person, '__proto__', { value: { polluted: true } })
        ],
        [
          'deleting "__proto__"',
          ({ person }) =>
            () =>
              delete person['__proto__']
        ],
        [
          'Object.setPrototypeOf() is called',
          ({ person }) =>
            () =>
              Object.setPrototypeOf(person, { polluted: true })
        ]
      ])

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))
      .and('should not change the prototype', ({ person }) => expect(Object.getPrototypeOf(person)).toBeNull())
      .and('should not have "polluted"', ({ person }) => expect(person['polluted']).toBeUndefined())
      .and('should not save to the overlay', ({ person }) => {
        person[Symbol.checkpoint]();

        expect(Reflect.ownKeys(person)).toEqual(['age', 'name']);
      })
      .and('should not pollute Object.prototype', () => expect('polluted' in {}).toBe(false));

    bdd
      .given('an initial object with "__proto__"', () => JSON.parse('{"__proto__":{"polluted":true}}'))

      .when('an undoable object is created with the initial object', initial => () => createUndoableObject(initial))

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))
      .and('should not pollute the prototype', () => expect('polluted' in {}).toBe(false));
  },
  facility
);

scenario(
  'UndoableObject property values are always reproducible',
  bdd => {
    bdd
      .given('a person named John', () => ({ person: createUndoableObject<Person>({ age: 0, name: 'John' }) }))

      .when('getting the property descriptor', ({ person }) => Object.getOwnPropertyDescriptor(person, 'name'))

      .then('should be an enumerable writable data property', (_, descriptor) =>
        expect(descriptor).toEqual({ configurable: true, enumerable: true, value: 'John', writable: true })
      )

      .when('getting the property descriptor of a changed property', ({ person }) => {
        person.name = 'Jane';

        return Object.getOwnPropertyDescriptor(person, 'name');
      })

      .then('should be an enumerable writable data property with the dirty value', (_, descriptor) =>
        expect(descriptor).toEqual({ configurable: true, enumerable: true, value: 'Jane', writable: true })
      );

    for (const [name, descriptor] of [
      ['a getter', { configurable: true, enumerable: true, get: () => 1 }],
      ['a setter', { configurable: true, enumerable: true, set: () => {} }],
      ['a non-enumerable property', { configurable: true, enumerable: false, value: 1, writable: true }],
      ['a non-writable property', { configurable: true, enumerable: true, value: 1, writable: false }],
      ['a non-configurable property', { configurable: false, enumerable: true, value: 1, writable: true }],
      ['a property with default attributes', { value: 1, writable: false }]
    ] as const) {
      bdd
        .given('a person named John', () => ({
          person: createUndoableObject<WithCustomProperties<Person>>({ age: 0, name: 'John' })
        }))

        .when(`${name} is defined`, ({ person }) => {
          try {
            Object.defineProperty(person, 'extra', descriptor);
          } catch (error) {
            return error;
          }

          return undefined;
        })

        .then('should throw TypeError', (_, error) => expect(error).toBeInstanceOf(TypeError))
        .and('should not save to the overlay', ({ person }) => expect('extra' in person).toBe(false))

        .when('checkpoint() is called', ({ person }) => person[Symbol.checkpoint]())

        .then('should not commit the property', ({ person }) => expect('extra' in person).toBe(false));
    }

    bdd
      .given('a person named John', () => ({
        person: createUndoableObject<WithCustomProperties<Person>>({ age: 0, name: 'John' })
      }))

      .when('a data property is defined without attributes', ({ person }) => {
        Object.defineProperty(person, 'extra', { value: 1 });
        Object.defineProperty(person, 'name', {});
        Object.defineProperty(person, 'empty', {});

        return person[Symbol.checkpoint]();
      })

      .then('should commit as an ordinary property', ({ person }) => {
        expect(person['extra']).toBe(1);
        expect(person['name']).toBe('John');
        expect('empty' in person).toBe(true);
        expect(person['empty']).toBeUndefined();
        expect(Object.keys(person)).toEqual(['age', 'name', 'extra', 'empty']);
      });

    bdd
      .given('a person named John', () => ({ person: createUndoableObject<Person>({ age: 0, name: 'John' }) }))

      .when.oneOf<() => unknown>([
        [
          'Object.preventExtensions() is called',
          ({ person }) =>
            () =>
              Object.preventExtensions(person)
        ],
        [
          'Object.freeze() is called',
          ({ person }) =>
            () =>
              Object.freeze(person)
        ],
        [
          'Object.seal() is called',
          ({ person }) =>
            () =>
              Object.seal(person)
        ]
      ])

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))
      .and('should still be extensible', ({ person }) => expect(Object.isExtensible(person)).toBe(true));

    bdd
      .given('a person named John', () => ({ person: createUndoableObject<Person>({ age: 0, name: 'John' }) }))

      .when('Object.assign() is called', ({ person }) => Object.assign(person, { hobby: 'chess', name: 'Jane' }))

      .then('should return the undoable object', ({ person }, result) => expect(result).toBe(person))
      .and('should dirty read', ({ person }) => expect({ ...person }).toEqual({ age: 0, hobby: 'chess', name: 'Jane' }))

      .when('restore() is called', ({ person }) => person[Symbol.restore]())

      .then('should undo the changes', ({ person }) => expect({ ...person }).toEqual({ age: 0, name: 'John' }));
  },
  facility
);

scenario(
  'UndoableObject operations on non-undoable objects',
  bdd => {
    bdd.given
      .oneOf<object>([
        ['a plain object', () => ({})],
        ['an undoable object from Object.create()', () => Object.create(createUndoableObject({}))],
        ['a copy of an undoable object', () => ({ ...createUndoableObject({ value: 1 }) })]
      ])

      .when('getting the operations', object => [
        (object as Partial<UndoableObject>)[Symbol.checkpoint],
        (object as Partial<UndoableObject>)[Symbol.restore]
      ])

      .then('should not have the operations', (_, operations) => expect(operations).toEqual([undefined, undefined]));
  },
  facility
);

scenario(
  'UndoableObject with initial values',
  bdd => {
    const symbol = globalThis.Symbol('symbol');

    bdd
      .given('an initial object', () => {
        let getterCalls = 0;
        const initial = {
          age: 18,
          get computed() {
            return ++getterCalls;
          },
          name: 'John',
          [symbol]: 'symbol'
        };

        Object.defineProperty(initial, 'hidden', { enumerable: false, value: 'hidden' });

        return { initial };
      })

      .when('an undoable object is created with the initial object', ({ initial }) => createUndoableObject(initial))

      .then('should have the initial values', (_, undoable) => {
        expect(undoable.age).toBe(18);
        expect(undoable.name).toBe('John');
        expect(undoable[symbol]).toBe('symbol');
      })
      .and('should evaluate getters once as data properties', (_, undoable) => {
        expect(undoable.computed).toBe(1);
        expect(undoable.computed).toBe(1);
        expect(Object.getOwnPropertyDescriptor(undoable, 'computed')).toHaveProperty('value', 1);
      })
      .and('should not have non-enumerable properties of the initial object', (_, undoable) =>
        expect('hidden' in undoable).toBe(false)
      )
      .and('should enumerate the initial values', (_, undoable) => {
        expect(Object.keys(undoable)).toEqual(['age', 'computed', 'name']);
        expect(Reflect.ownKeys(undoable)).toEqual(['age', 'computed', 'name', symbol]);
        expect(JSON.parse(JSON.stringify(undoable))).toEqual({ age: 18, computed: 1, name: 'John' });
      })
      .and('should not reference the initial object', ({ initial }, undoable) => {
        initial.name = 'Jane';

        expect(undoable.name).toBe('John');
      })
      .and('should not modify the initial object', ({ initial }, undoable) => {
        undoable.age = 99;
        undoable[Symbol.checkpoint]();

        expect(initial.age).toBe(18);
      })
      .and('should undo symbol keys', (_, undoable) => {
        undoable[symbol] = 'changed';

        expect(undoable[symbol]).toBe('changed');
        expect(undoable[Symbol.restore]()).toBe(true);
        expect(undoable[symbol]).toBe('symbol');
      });

    bdd
      .given('no initial object', () => ({}))

      .when('an undoable object is created', () => createUndoableObject<{ value?: number }>())

      .then('should be empty', (_, undoable) => {
        expect(Reflect.ownKeys(undoable)).toEqual([]);
        expect(JSON.stringify(undoable)).toBe('{}');
      })
      .and('should commit', (_, undoable) => {
        undoable.value = 1;

        expect(undoable[Symbol.checkpoint]()).toBe(true);
        expect(undoable.value).toBe(1);
      });
  },
  facility
);

scenario(
  'UndoableObject operations',
  bdd => {
    bdd
      .given('a person named John', () => ({
        person: createUndoableObject<WithCustomProperties<Person>>({ age: 0, name: 'John' })
      }))

      .when('a change is made', ({ person }) => {
        person.name = 'Jane';
      })

      .then('the symbols should be registered in the global symbol registry', () => {
        expect(Symbol.checkpoint).toBe(globalThis.Symbol.for('undoability.checkpoint'));
        expect(Symbol.restore).toBe(globalThis.Symbol.for('undoability.restore'));
      })
      .and('the operations should be functions', ({ person }) => {
        expect(typeof person[Symbol.checkpoint]).toBe('function');
        expect(typeof person[Symbol.restore]).toBe('function');
      })
      .and('the operations should be detectable with "in"', ({ person }) => {
        expect(Symbol.checkpoint in person).toBe(true);
        expect(Symbol.restore in person).toBe(true);
      })
      .and('the operations should not be own properties', ({ person }) => {
        for (const symbol of [Symbol.checkpoint, Symbol.restore]) {
          expect(Reflect.ownKeys(person)).not.toContain(symbol);
          expect(Object.getOwnPropertyDescriptor(person, symbol)).toBeUndefined();
          expect(Object.getOwnPropertySymbols({ ...person })).not.toContain(symbol);
        }

        expect(JSON.parse(JSON.stringify(person))).toEqual({ age: 0, name: 'Jane' });
      })
      .and('setting, defining, or deleting the operations should throw', ({ person }) => {
        for (const symbol of [Symbol.checkpoint, Symbol.restore]) {
          expect(() => ((person as Record<symbol, unknown>)[symbol] = () => false)).toThrow(TypeError);
          expect(() => Object.defineProperty(person, symbol, { value: () => false })).toThrow(TypeError);
          expect(() => delete (person as Record<symbol, unknown>)[symbol]).toThrow(TypeError);
        }
      })
      .and('the operations should work when detached from the object', ({ person }) => {
        const restore = person[Symbol.restore];

        expect(restore()).toBe(true);
        expect(person.name).toBe('John');
      });

    bdd.given
      .oneOf<object>([
        ['an initial object with the checkpoint symbol', () => ({ [Symbol.checkpoint]: () => false })],
        ['an initial object with the restore symbol', () => ({ [Symbol.restore]: () => false })]
      ])

      .when('an undoable object is created with the initial object', initial => () => createUndoableObject(initial))

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError));
  },
  facility
);

// Loading another copy of the module, similar to loading 2 versions of the package.
const anotherCopy: typeof import('./createUndoableObject.ts') = await import(
  new URL('./createUndoableObject.ts?another-copy', import.meta.url).href
);

const anotherCopySymbol: typeof import('./symbol.ts') = await import(
  new URL('./symbol.ts?another-copy', import.meta.url).href
);

scenario(
  'UndoableObject with multiple copies of the module',
  bdd => {
    bdd
      .given('a person created by another copy of the module', () => ({
        person: anotherCopy.createUndoableObject<Person>({ age: 0, name: 'John' })
      }))

      .when('checkpoint() is called', ({ person }) => {
        person.name = 'Jane';

        return person[Symbol.checkpoint]();
      })

      .then('another copy should be a different module instance', () => {
        expect(anotherCopy.createUndoableObject).not.toBe(createUndoableObject);
        expect(anotherCopySymbol.checkpoint).toBe(Symbol.checkpoint);
        expect(anotherCopySymbol.restore).toBe(Symbol.restore);
      })
      .and('should return true', (_, result) => expect(result).toBe(true))
      .and('should checkpoint the changes', ({ person }) => expect(person.name).toBe('Jane'))

      .when('restore() is called', ({ person }) => {
        person.name = 'Joe';

        return person[Symbol.restore]();
      })

      .then('should return true', (_, result) => expect(result).toBe(true))
      .and('should restore the changes', ({ person }) => expect(person.name).toBe('Jane'));
  },
  facility
);
