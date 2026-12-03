import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { commit, createCommittable, draft, rollback, type Committable, type Draft } from './createCommittable.ts';

const facility = { afterEach, beforeEach, describe, it };

type Person = { age: number; hobby?: string; name: string };

type WithCustomProperties<T> = T & Record<string, unknown>;

type Key = string | symbol;

const symbolKey = Symbol('symbol key');

scenario(
  'Committable2 draft/commit/rollback',
  bdd => {
    const drafting = bdd
      .given('a person named John', () => ({ person: createCommittable<Person>({ age: 0, name: 'John' }) }))

      .when('draft() is called and changes are made to the draft', ({ person }) => {
        const personDraft = draft(person);

        personDraft.name = 'Jane';
        personDraft.age++;

        return personDraft;
      })

      .then('the committable object should be a plain object without prototype', ({ person }) =>
        expect(Object.getPrototypeOf(person)).toBeNull()
      )
      .and('the draft should be a plain object without prototype', (_, personDraft) =>
        expect(Object.getPrototypeOf(personDraft)).toBeNull()
      )
      .and('should dirty read on the draft', (_, personDraft) => {
        expect(personDraft.name).toBe('Jane');
        expect(personDraft.age).toBe(1);
      })
      .and('should clean read on the committable object', ({ person }) => {
        expect(person.name).toBe('John');
        expect(person.age).toBe(0);
      })
      .and('the committable object should be read-only', ({ person }) =>
        expect(() => {
          // @ts-expect-error the committable object is read-only.
          person.name = 'Joe';
        }).toThrow(TypeError)
      )
      .and('calling draft() again should throw', ({ person }) => expect(() => draft(person)).toThrow(TypeError))
      .and('calling draft() on the draft should throw', (_, personDraft) =>
        expect(() => draft(personDraft as unknown as Committable<Person>)).toThrow(TypeError)
      )
      .and('calling commit() on the committable object should throw', ({ person }) =>
        expect(() => commit(person as unknown as Draft<Person>)).toThrow(TypeError)
      )
      .and('should enumerate changes on the draft', (_, personDraft) =>
        expect({ ...personDraft }).toEqual({ age: 1, name: 'Jane' })
      )
      .and('should enumerate committed values on the committable object', ({ person }) =>
        expect({ ...person }).toEqual({ age: 0, name: 'John' })
      );

    drafting
      .when('commit() is called', (_, personDraft) => ({ personDraft, result: commit(personDraft) }))

      .then('should return the committable object', ({ person }, { result }) => expect(result).toBe(person))
      .and('should apply changes to the committable object', ({ person }) => {
        expect(person.name).toBe('Jane');
        expect(person.age).toBe(1);
      })
      .and('the draft should not be usable', (_, { personDraft }) => {
        expect(() => personDraft.name).toThrow(TypeError);
        expect(() => {
          personDraft.name = 'Joe';
        }).toThrow(TypeError);
        expect(() => commit(personDraft)).toThrow(TypeError);
        expect(() => rollback(personDraft)).toThrow(TypeError);
      })

      .when('draft() is called again', ({ person }, { personDraft }) => ({ personDraft, nextDraft: draft(person) }))

      .then('should reuse the draft', (_, { personDraft, nextDraft }) => expect(nextDraft).toBe(personDraft))
      .and('should read committed values', (_, { nextDraft }) => {
        expect(nextDraft.name).toBe('Jane');
        expect(nextDraft.age).toBe(1);
      });

    drafting
      .when('rollback() is called', (_, personDraft) => rollback(personDraft))

      .then('should return the committable object', ({ person }, result) => expect(result).toBe(person))
      .and('should not apply changes to the committable object', ({ person }) => {
        expect(person.name).toBe('John');
        expect(person.age).toBe(0);
      })

      .when('draft() is called again', ({ person }) => draft(person))

      .then('should not have any changes', (_, personDraft) => {
        expect(personDraft.name).toBe('John');
        expect(personDraft.age).toBe(0);
      });
  },
  facility
);

scenario(
  'Committable2 adding and deleting properties',
  bdd => {
    bdd
      .given('a person named John', () => ({ person: createCommittable<Person>({ age: 0, name: 'John' }) }))

      .when('a property is added on the draft', ({ person }) => {
        const personDraft = draft(person);

        personDraft.hobby = 'chess';

        return personDraft;
      })

      .then('should dirty read on the draft', (_, personDraft) => {
        expect(personDraft.hobby).toBe('chess');
        expect('hobby' in personDraft).toBe(true);
        expect(Object.keys(personDraft)).toEqual(['age', 'name', 'hobby']);
      })
      .and('should clean read on the committable object', ({ person }) => {
        expect(person.hobby).toBeUndefined();
        expect('hobby' in person).toBe(false);
      })

      .when('commit() is called', (_, personDraft) => commit(personDraft))

      .then('should apply the property to the committable object', ({ person }) => {
        expect(person.hobby).toBe('chess');
        expect('hobby' in person).toBe(true);
      })
      .and('should enumerate the property', ({ person }) =>
        expect(Object.keys(person)).toEqual(['age', 'name', 'hobby'])
      )
      .and('should serialize the property', ({ person }) =>
        expect(JSON.parse(JSON.stringify(person))).toEqual({ age: 0, hobby: 'chess', name: 'John' })
      )

      .when('the property is deleted on the draft', ({ person }) => {
        const personDraft = draft(person);

        delete personDraft.hobby;

        return personDraft;
      })

      .then('should be deleted on the draft', (_, personDraft) => {
        expect(personDraft.hobby).toBeUndefined();
        expect('hobby' in personDraft).toBe(false);
        expect(Object.keys(personDraft)).toEqual(['age', 'name']);
        expect(Object.getOwnPropertyDescriptor(personDraft, 'hobby')).toBeUndefined();
      })
      .and('should not be deleted on the committable object', ({ person }) => expect(person.hobby).toBe('chess'))

      .when('commit() is called', (_, personDraft) => commit(personDraft))

      .then('should be deleted on the committable object', ({ person }) => {
        expect(person.hobby).toBeUndefined();
        expect('hobby' in person).toBe(false);
        expect(Object.keys(person)).toEqual(['age', 'name']);
      });

    bdd
      .given('a person named John', () => ({ person: createCommittable<Person>({ age: 0, name: 'John' }) }))

      .when('a property is added then deleted on the draft', ({ person }) => {
        const personDraft = draft(person);

        personDraft.hobby = 'chess';
        delete personDraft.hobby;

        return commit(personDraft);
      })

      .then('should not add the property', ({ person }) => expect('hobby' in person).toBe(false));

    bdd
      .given('a person named John', () => ({ person: createCommittable<Person>({ age: 0, name: 'John' }) }))

      .when('a property is deleted then set again on the draft', ({ person }) => {
        const personDraft = draft(person) as Partial<Draft<Person>>;

        delete personDraft.name;
        personDraft.name = 'Jane';

        return commit(personDraft as Draft<Person>);
      })

      .then('should keep the new value', ({ person }) => expect(person.name).toBe('Jane'));

    bdd
      .given('a committable object with string keys', () => ({
        committable: createCommittable<Record<Key, unknown>>({ name: 'John', 2: 'two' })
      }))

      .when('integer-like, string and symbol keys are added on the draft', ({ committable }) => {
        const committableDraft = draft(committable);

        committableDraft[symbolKey] = 'symbol';
        committableDraft['hobby'] = 'chess';
        committableDraft['10'] = 'ten';
        committableDraft['0'] = 'first';

        return { committableDraft, draftKeys: Reflect.ownKeys(committableDraft) };
      })

      .then('should enumerate the draft in the same order as an ordinary object', (_, { draftKeys }) =>
        expect(draftKeys).toEqual(['0', '2', '10', 'name', 'hobby', symbolKey])
      )
      .and('should enumerate in the same order after commit', (_, { committableDraft, draftKeys }) => {
        const committable = commit(committableDraft);

        expect(Reflect.ownKeys(committable)).toEqual(draftKeys);
        expect(JSON.stringify(committable)).toBe('{"0":"first","2":"two","10":"ten","name":"John","hobby":"chess"}');
      });

    bdd
      .given('a person with a property of value undefined', () => ({
        // Partial does not add `undefined`.
        person: createCommittable<{ [P in keyof Person]?: Person[P] | undefined }>({ name: undefined })
      }))

      .when('draft() is called', ({ person }) => draft(person))

      .then('the property should exist on the draft', (_, personDraft) => {
        expect('name' in personDraft).toBe(true);
        expect(Object.keys(personDraft)).toEqual(['name']);
      })
      .and('the property should exist on the committable object', ({ person }) => {
        expect('name' in person).toBe(true);
        expect(Object.keys(person)).toEqual(['name']);
      });
  },
  facility
);

scenario(
  'Committable2 with toJSON() declared in userland',
  bdd => {
    type SerializablePerson = Person & { toJSON(this: Person): object };

    bdd
      .given('a serializable person named John', () => ({
        person: createCommittable<SerializablePerson>({
          age: 0,
          name: 'John',
          toJSON() {
            return { ...this, toJSON: undefined, type: 'person' };
          }
        })
      }))

      .when('draft() is called and changes are made to the draft', ({ person }) => {
        const personDraft = draft(person);

        personDraft.name = 'Jane';

        return personDraft;
      })

      .then('toJSON() on the committable object should return committed values', ({ person }) =>
        expect(person.toJSON()).toEqual({ age: 0, name: 'John', type: 'person' })
      )
      .and('JSON.parse(JSON.stringify()) on the committable object should equal toJSON()', ({ person }) =>
        expect(JSON.parse(JSON.stringify(person))).toEqual(person.toJSON())
      )
      .and('toJSON() on the draft should return dirty values', (_, personDraft) =>
        expect(personDraft.toJSON()).toEqual({ age: 0, name: 'Jane', type: 'person' })
      )
      .and('JSON.parse(JSON.stringify()) on the draft should equal toJSON()', (_, personDraft) =>
        expect(JSON.parse(JSON.stringify(personDraft))).toEqual(personDraft.toJSON())
      )

      .when('commit() is called', (_, personDraft) => commit(personDraft))

      .then('JSON.parse(JSON.stringify()) on the committable object should return committed values', ({ person }) =>
        expect(JSON.parse(JSON.stringify(person))).toEqual({ age: 0, name: 'Jane', type: 'person' })
      );
  },
  facility
);

scenario(
  'Committable2 without toJSON()',
  bdd => {
    bdd
      .given('a person named John', () => ({ person: createCommittable<Person>({ age: 0, name: 'John' }) }))

      .when('draft() is called and changes are made to the draft', ({ person }) => {
        const personDraft = draft(person);

        personDraft.name = 'Jane';
        personDraft.hobby = 'chess';

        return personDraft;
      })

      .then('JSON.parse(JSON.stringify()) on the committable object should return committed values', ({ person }) =>
        expect(JSON.parse(JSON.stringify(person))).toEqual({ age: 0, name: 'John' })
      )
      .and('JSON.parse(JSON.stringify()) on the draft should return dirty values', (_, personDraft) =>
        expect(JSON.parse(JSON.stringify(personDraft))).toEqual({ age: 0, hobby: 'chess', name: 'Jane' })
      )
      .and('JSON.parse(JSON.stringify()) should equal spreading own properties', ({ person }, personDraft) => {
        expect(JSON.parse(JSON.stringify(person))).toEqual({ ...person });
        expect(JSON.parse(JSON.stringify(personDraft))).toEqual({ ...personDraft });
      })

      .when('commit() is called', (_, personDraft) => commit(personDraft))

      .then('JSON.parse(JSON.stringify()) on the committable object should return committed values', ({ person }) =>
        expect(JSON.parse(JSON.stringify(person))).toEqual({ age: 0, hobby: 'chess', name: 'Jane' })
      );
  },
  facility
);

scenario(
  'Committable2 without reserved names',
  bdd => {
    bdd.given
      .oneOf<{ key: string; person: Committable<WithCustomProperties<Person>> }>(
        ['commit', 'constructor', 'draft', 'hasOwnProperty', 'prototype', 'rollback', 'toString'].map(
          key =>
            [
              `a person and the key ${JSON.stringify(key)}`,
              () => ({ key, person: createCommittable<WithCustomProperties<Person>>({ age: 0, name: 'John' }) })
            ] as const
        )
      )

      .when('getting it on the committable object', ({ key, person }) => person[key])

      .then('should return undefined', (_, value) => expect(value).toBeUndefined())

      .when('it is set on the draft and committed', ({ key, person }) => {
        const personDraft = draft(person);

        personDraft[key] = 'value';

        return commit(personDraft);
      })

      .then('should be an ordinary property', ({ key, person }) => {
        expect(person[key]).toBe('value');
        expect(Object.keys(person)).toEqual(['age', 'name', key]);
        expect(JSON.parse(JSON.stringify(person))).toEqual({ age: 0, name: 'John', [key]: 'value' });
      })
      .and('draft() and commit() should still work', ({ person }) => {
        const personDraft = draft(person);

        personDraft.age = 1;

        expect(commit(personDraft)).toBe(person);
        expect(person.age).toBe(1);
      });
  },
  facility
);

scenario(
  'Committable2 with dangerous names',
  bdd => {
    bdd
      .given('a person named John', () => ({
        person: createCommittable<WithCustomProperties<Person>>({ age: 0, name: 'John' })
      }))

      .when.oneOf<() => void>([
        [
          'setting "__proto__" on the draft',
          ({ person }) =>
            () => {
              const personDraft = draft(person);

              try {
                personDraft['__proto__'] = { polluted: true };
              } finally {
                rollback(personDraft);
              }
            }
        ],
        [
          'defining "__proto__" on the draft',
          ({ person }) =>
            () => {
              const personDraft = draft(person);

              try {
                Object.defineProperty(personDraft, '__proto__', { value: { polluted: true } });
              } finally {
                rollback(personDraft);
              }
            }
        ],
        [
          'deleting "__proto__" on the draft',
          ({ person }) =>
            () => {
              const personDraft = draft(person);

              try {
                delete personDraft['__proto__'];
              } finally {
                rollback(personDraft);
              }
            }
        ],
        [
          'Object.setPrototypeOf() is called on the draft',
          ({ person }) =>
            () => {
              const personDraft = draft(person);

              try {
                Object.setPrototypeOf(personDraft, { polluted: true });
              } finally {
                rollback(personDraft);
              }
            }
        ],
        [
          'Object.setPrototypeOf() is called on the committable object',
          ({ person }) =>
            () =>
              Object.setPrototypeOf(person, { polluted: true })
        ]
      ])

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))
      .and('should not change the prototype', ({ person }) => expect(Object.getPrototypeOf(person)).toBeNull())
      .and('should not have "polluted"', ({ person }) => expect(person['polluted']).toBeUndefined())
      .and('should not pollute Object.prototype', () => expect('polluted' in {}).toBe(false));

    bdd
      .given('an initial object with "__proto__"', () => JSON.parse('{"__proto__":{"polluted":true}}'))

      .when('a committable object is created with the initial object', initial => () => createCommittable(initial))

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))
      .and('should not pollute the prototype', () => expect('polluted' in {}).toBe(false));
  },
  facility
);

scenario(
  'Committable2 is locked down',
  bdd => {
    bdd
      .given('a person named John', () => ({
        person: createCommittable<WithCustomProperties<Person>>({ age: 0, name: 'John' })
      }))

      .when.oneOf<() => unknown>([
        [
          'setting a property on the committable object',
          ({ person }) =>
            () =>
              ((person as WithCustomProperties<object>)['name'] = 'Jane')
        ],
        [
          'adding a property on the committable object',
          ({ person }) =>
            () =>
              ((person as WithCustomProperties<object>)['hobby'] = 'chess')
        ],
        [
          'deleting a property on the committable object',
          ({ person }) =>
            () =>
              delete (person as WithCustomProperties<object>)['name']
        ],
        [
          'defining a property on the committable object',
          ({ person }) =>
            () =>
              Object.defineProperty(person, 'name', { value: 'Jane' })
        ],
        [
          'defining a getter on the committable object',
          ({ person }) =>
            () =>
              Object.defineProperty(person, 'name', { get: () => 'Jane' })
        ],
        [
          'Object.assign() to the committable object',
          ({ person }) =>
            () =>
              Object.assign(person, { name: 'Jane' })
        ],
        [
          'Object.freeze() the committable object',
          ({ person }) =>
            () =>
              Object.freeze(person)
        ],
        [
          'Object.seal() the committable object',
          ({ person }) =>
            () =>
              Object.seal(person)
        ],
        [
          'Object.preventExtensions() the committable object',
          ({ person }) =>
            () =>
              Object.preventExtensions(person)
        ],
        [
          'Reflect.set() on the committable object',
          ({ person }) =>
            () =>
              Reflect.set(person, 'name', 'Jane')
        ]
      ])

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))
      .and('should not modify the committable object', ({ person }) => {
        expect({ ...person }).toEqual({ age: 0, name: 'John' });
        expect(Object.isExtensible(person)).toBe(true);
      });

    bdd
      .given('a person named John', () => ({ person: createCommittable<Person>({ age: 0, name: 'John' }) }))

      .when('getting the property descriptor on the committable object', ({ person }) =>
        Object.getOwnPropertyDescriptor(person, 'name')
      )

      .then('should be an enumerable read-only data property', (_, descriptor) =>
        expect(descriptor).toEqual({ configurable: true, enumerable: true, value: 'John', writable: false })
      )

      .when('getting the property descriptor on the draft', ({ person }) =>
        Object.getOwnPropertyDescriptor(draft(person), 'name')
      )

      .then('should be an enumerable writable data property', (_, descriptor) =>
        expect(descriptor).toEqual({ configurable: true, enumerable: true, value: 'John', writable: true })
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
          person: createCommittable<WithCustomProperties<Person>>({ age: 0, name: 'John' })
        }))

        .when(`${name} is defined on the draft`, ({ person }) => {
          const personDraft = draft(person);

          try {
            Object.defineProperty(personDraft, 'extra', descriptor);
          } catch (error) {
            return { error, personDraft };
          }

          return { error: undefined, personDraft };
        })

        .then('should throw TypeError', (_, { error }) => expect(error).toBeInstanceOf(TypeError))
        .and('should not save to the overlay', (_, { personDraft }) => expect('extra' in personDraft).toBe(false))

        .when('commit() is called', (_, { personDraft }) => commit(personDraft))

        .then('should not commit the property', ({ person }) => expect('extra' in person).toBe(false));
    }

    bdd
      .given('a person named John', () => ({
        person: createCommittable<WithCustomProperties<Person>>({ age: 0, name: 'John' })
      }))

      .when('a data property is defined on the draft without attributes', ({ person }) => {
        const personDraft = draft(person);

        Object.defineProperty(personDraft, 'extra', { value: 1 });
        Object.defineProperty(personDraft, 'name', {});

        return commit(personDraft);
      })

      .then('should commit as an ordinary property', ({ person }) => {
        expect(person['extra']).toBe(1);
        expect(person['name']).toBe('John');
        expect(Object.keys(person)).toEqual(['age', 'name', 'extra']);
      });

    bdd
      .given('a person named John', () => ({ person: createCommittable<Person>({ age: 0, name: 'John' }) }))

      .when('draft() is called', ({ person }) => draft(person))

      .then('Object.preventExtensions() on the draft should throw', (_, personDraft) =>
        expect(() => Object.preventExtensions(personDraft)).toThrow(TypeError)
      )
      .and('Object.freeze() on the draft should throw', (_, personDraft) =>
        expect(() => Object.freeze(personDraft)).toThrow(TypeError)
      );
  },
  facility
);

scenario(
  'Committable2 with invalid arguments',
  bdd => {
    bdd.given
      .oneOf<object>([
        ['a plain object', () => ({})],
        ['a committable object from Object.create()', () => Object.create(createCommittable({}))],
        ['a copy of a committable object', () => ({ ...createCommittable({ value: 1 }) })]
      ])

      .when.oneOf<() => unknown>([
        ['draft() is called', object => () => draft(object as Committable)],
        ['commit() is called', object => () => commit(object as Draft)],
        ['rollback() is called', object => () => rollback(object as Draft)]
      ])

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError));
  },
  facility
);

scenario(
  'Committable2 with initial values',
  bdd => {
    const symbol = Symbol('symbol');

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

      .when('a committable object is created with the initial object', ({ initial }) => createCommittable(initial))

      .then('should have the initial values', (_, committable) => {
        expect(committable.age).toBe(18);
        expect(committable.name).toBe('John');
        expect(committable[symbol]).toBe('symbol');
      })
      .and('should evaluate getters once as data properties', (_, committable) => {
        expect(committable.computed).toBe(1);
        expect(committable.computed).toBe(1);
        expect(Object.getOwnPropertyDescriptor(committable, 'computed')).toHaveProperty('value', 1);
      })
      .and('should not have non-enumerable properties of the initial object', (_, committable) =>
        expect('hidden' in committable).toBe(false)
      )
      .and('should enumerate the initial values', (_, committable) => {
        expect(Object.keys(committable)).toEqual(['age', 'computed', 'name']);
        expect(Reflect.ownKeys(committable)).toEqual(['age', 'computed', 'name', symbol]);
        expect(JSON.parse(JSON.stringify(committable))).toEqual({ age: 18, computed: 1, name: 'John' });
      })
      .and('should not reference the initial object', ({ initial }, committable) => {
        initial.name = 'Jane';

        expect(committable.name).toBe('John');
      })
      .and('should draft and commit symbol keys', (_, committable) => {
        const committableDraft = draft(committable);

        committableDraft[symbol] = 'changed';

        expect(committable[symbol]).toBe('symbol');
        expect(commit(committableDraft)).toBe(committable);
        expect(committable[symbol]).toBe('changed');
      });

    bdd
      .given('no initial object', () => ({}))

      .when('a committable object is created', () => createCommittable<{ value?: number }>())

      .then('should be empty', (_, committable) => {
        expect(Reflect.ownKeys(committable)).toEqual([]);
        expect(JSON.stringify(committable)).toBe('{}');
      })
      .and('should draft and commit', (_, committable) => {
        const committableDraft = draft(committable);

        committableDraft.value = 1;

        expect(commit(committableDraft).value).toBe(1);
      });
  },
  facility
);

scenario(
  'Committable2 internals',
  bdd => {
    const internals = Symbol.for('@compulim/committable/createCommittable/internals@1');

    bdd
      .given('a person named John', () => ({
        person: createCommittable<WithCustomProperties<Person>>({ age: 0, name: 'John' })
      }))

      .when('draft() is called', ({ person }) => draft(person))

      .then('the internals should not be visible', ({ person }, personDraft) => {
        for (const object of [person, personDraft]) {
          expect(internals in object).toBe(false);
          expect(Reflect.ownKeys(object)).not.toContain(internals);
          expect(Object.getOwnPropertyDescriptor(object, internals)).toBeUndefined();
          expect(Object.getOwnPropertySymbols({ ...object })).not.toContain(internals);
        }
      })
      .and('setting, defining, or deleting the internals on the draft should throw', (_, personDraft) => {
        expect(() => ((personDraft as Record<symbol, unknown>)[internals] = {})).toThrow(TypeError);
        expect(() => Object.defineProperty(personDraft, internals, { value: {} })).toThrow(TypeError);
        expect(() => delete (personDraft as Record<symbol, unknown>)[internals]).toThrow(TypeError);
      })
      .and('the internals should be frozen', ({ person }, personDraft) => {
        expect(Object.isFrozen((person as Record<symbol, unknown>)[internals])).toBe(true);
        expect(Object.isFrozen((personDraft as Record<symbol, unknown>)[internals])).toBe(true);
      });

    bdd
      .given('an initial object with the internals symbol', () => ({ [internals]: { draft: () => ({}) } }))

      .when('a committable object is created with the initial object', initial => () => createCommittable(initial))

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError));
  },
  facility
);

// Loading another copy of the module, similar to loading 2 versions of the package.
const anotherCopy: typeof import('./createCommittable.ts') = await import(
  new URL('./createCommittable.ts?another-copy', import.meta.url).href
);

scenario(
  'Committable2 with multiple copies of the module',
  bdd => {
    bdd
      .given('a person created by another copy of the module', () => ({
        person: anotherCopy.createCommittable<Person>({ age: 0, name: 'John' })
      }))

      .when('draft(), and commit() of this copy are called', ({ person }) => {
        const personDraft = draft(person);

        personDraft.name = 'Jane';

        return commit(personDraft);
      })

      .then('another copy should be a different module instance', () => {
        expect(anotherCopy.createCommittable).not.toBe(createCommittable);
        expect(anotherCopy.draft).not.toBe(draft);
      })
      .and('should return the committable object', ({ person }, result) => expect(result).toBe(person))
      .and('should commit the changes', ({ person }) => expect(person.name).toBe('Jane'))

      .when('draft() of this copy and rollback() of another copy are called', ({ person }) => {
        const personDraft = draft(person);

        personDraft.name = 'Joe';

        return anotherCopy.rollback(personDraft);
      })

      .then('should rollback the changes', ({ person }) => expect(person.name).toBe('Jane'));
  },
  facility
);
