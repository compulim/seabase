import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Committable, type Draft } from './Committable.ts';

const facility = { afterEach, beforeEach, describe, it };

class Person extends Committable {
  constructor(name: string) {
    super();

    this.name = name;
  }

  age = 0;
  name: string;

  get greeting(): string {
    return `Hello, ${this.name}.`;
  }

  set nickname(value: string) {
    this.name = value;
  }

  birthday(): void {
    this.age++;
  }
}

class SerializablePerson extends Person {
  toJSON(): object {
    return { ...this, greeting: this.greeting, type: 'person' };
  }
}

type WithCustomProperties<T> = T & Record<string, unknown>;

scenario(
  'Committable draft/commit/rollback',
  bdd => {
    const drafting = bdd
      .given('a Person named John', () => ({ person: new Person('John') }))

      .when('draft() is called and changes are made to the draft', ({ person }) => {
        const draft = person.draft();

        draft.name = 'Jane';
        draft.birthday();

        return draft;
      })

      .then('the committable object should be an instance of Person', ({ person }) => {
        expect(person).toBeInstanceOf(Person);
        expect(person).toBeInstanceOf(Committable);
      })
      .and('the draft should be an instance of Person', (_, draft) => expect(draft).toBeInstanceOf(Person))
      .and('should dirty read on the draft', (_, draft) => {
        expect(draft.name).toBe('Jane');
        expect(draft.age).toBe(1);
      })
      .and('getters should dirty read on the draft', (_, draft) => expect(draft.greeting).toBe('Hello, Jane.'))
      .and('should clean read on the committable object', ({ person }) => {
        expect(person.name).toBe('John');
        expect(person.age).toBe(0);
        expect(person.greeting).toBe('Hello, John.');
      })
      .and('the committable object should be read-only', ({ person }) => {
        expect(() => {
          person.name = 'Joe';
        }).toThrow(TypeError);
        expect(() => person.birthday()).toThrow(TypeError);
      })
      .and('calling draft() again should throw', ({ person }) => expect(() => person.draft()).toThrow(TypeError))
      .and('calling draft() on the draft should throw', (_, draft) =>
        expect(() => {
          // @ts-expect-error a draft cannot be drafted again.
          draft.draft();
        }).toThrow(TypeError)
      )
      .and('should enumerate changes on the draft', (_, draft) =>
        expect({ ...draft }).toEqual({ age: 1, name: 'Jane' })
      )
      .and('should enumerate committed values on the committable object', ({ person }) =>
        expect({ ...person }).toEqual({ age: 0, name: 'John' })
      );

    drafting
      .when('a setter is called on the draft', (_, draft) => {
        draft.nickname = 'JJ';

        return draft;
      })

      .then('should save changes from the setter to the overlay', (_, draft) => expect(draft.name).toBe('JJ'))
      .and('should clean read on the committable object', ({ person }) => expect(person.name).toBe('John'));

    drafting
      .when('commit() is called', (_, draft) => ({ draft, result: draft.commit() }))

      .then('should return the committable object', ({ person }, { result }) => expect(result).toBe(person))
      .and('should apply changes to the committable object', ({ person }) => {
        expect(person.name).toBe('Jane');
        expect(person.age).toBe(1);
        expect(person.greeting).toBe('Hello, Jane.');
      })
      .and('the draft should not be usable', (_, { draft }) => {
        expect(() => draft.name).toThrow(TypeError);
        expect(() => {
          draft.name = 'Joe';
        }).toThrow(TypeError);
      })

      .when('draft() is called again', ({ person }, { draft }) => ({ draft, nextDraft: person.draft() }))

      .then('should reuse the draft', (_, { draft, nextDraft }) => expect(nextDraft).toBe(draft))
      .and('should read committed values', (_, { nextDraft }) => {
        expect(nextDraft.name).toBe('Jane');
        expect(nextDraft.age).toBe(1);
      });

    drafting
      .when('rollback() is called', (_, draft) => draft.rollback())

      .then('should return the committable object', ({ person }, result) => expect(result).toBe(person))
      .and('should not apply changes to the committable object', ({ person }) => {
        expect(person.name).toBe('John');
        expect(person.age).toBe(0);
      })

      .when('draft() is called again', ({ person }) => person.draft())

      .then('should not have any changes', (_, draft) => {
        expect(draft.name).toBe('John');
        expect(draft.age).toBe(0);
      });
  },
  facility
);

scenario(
  'Committable with custom properties',
  bdd => {
    bdd
      .given('a Person named John', () => ({ person: new Person('John') as WithCustomProperties<Person> }))

      .when('a custom property is set on the draft', ({ person }) => {
        const draft = person.draft() as WithCustomProperties<Draft<Person>>;

        draft['hobby'] = 'chess';

        return draft;
      })

      .then('should dirty read on the draft', (_, draft) => {
        expect(draft['hobby']).toBe('chess');
        expect('hobby' in draft).toBe(true);
      })
      .and('should clean read on the committable object', ({ person }) => {
        expect(person['hobby']).toBeUndefined();
        expect('hobby' in person).toBe(false);
      })

      .when('commit() is called', (_, draft) => draft.commit())

      .then('should apply the custom property to the committable object', ({ person }) => {
        expect(person['hobby']).toBe('chess');
        expect('hobby' in person).toBe(true);
      })
      .and('should enumerate the custom property', ({ person }) =>
        expect(Object.keys(person)).toEqual(['age', 'name', 'hobby'])
      )
      .and('should serialize the custom property', ({ person }) =>
        expect(JSON.parse(JSON.stringify(person))).toEqual({ age: 0, hobby: 'chess', name: 'John' })
      )

      .when('the custom property is deleted on the draft', ({ person }) => {
        const draft = person.draft() as WithCustomProperties<Draft<Person>>;

        delete draft['hobby'];

        return draft;
      })

      .then('should be deleted on the draft', (_, draft) => {
        expect(draft['hobby']).toBeUndefined();
        expect('hobby' in draft).toBe(false);
      })
      .and('should not be deleted on the committable object', ({ person }) => expect(person['hobby']).toBe('chess'))

      .when('commit() is called', (_, draft) => draft.commit())

      .then('should be deleted on the committable object', ({ person }) => {
        expect(person['hobby']).toBeUndefined();
        expect('hobby' in person).toBe(false);
      });
  },
  facility
);

scenario(
  'Committable deleting a declared member',
  bdd => {
    bdd
      .given('a Person named John', () => ({ person: new Person('John') }))

      .when('a declared member is deleted on the draft', ({ person }) => {
        const draft = person.draft() as Partial<Draft<Person>> & Pick<Draft<Person>, 'commit'>;

        delete draft.age;

        return draft;
      })

      .then('should be deleted on the draft', (_, draft) => expect(draft.age).toBeUndefined())
      .and('should not be deleted on the committable object', ({ person }) => expect(person.age).toBe(0))

      .when('commit() is called', (_, draft) => draft.commit())

      .then('should be deleted on the committable object', ({ person }) => expect('age' in person).toBe(false));
  },
  facility
);

scenario(
  'Committable with toJSON() declared in userland',
  bdd => {
    bdd
      .given('a SerializablePerson named John', () => ({
        person: new SerializablePerson('John') as WithCustomProperties<SerializablePerson>
      }))

      .when('draft() is called and changes are made to the draft', ({ person }) => {
        const draft = person.draft() as WithCustomProperties<Draft<SerializablePerson>>;

        draft.name = 'Jane';
        draft['hobby'] = 'chess';

        return draft;
      })

      .then('toJSON() on the committable object should return committed values', ({ person }) =>
        expect(person.toJSON()).toEqual({ age: 0, greeting: 'Hello, John.', name: 'John', type: 'person' })
      )
      .and('JSON.parse(JSON.stringify()) on the committable object should equal toJSON()', ({ person }) =>
        expect(JSON.parse(JSON.stringify(person))).toEqual(person.toJSON())
      )
      .and('toJSON() on the draft should return dirty values', (_, draft) =>
        expect(draft.toJSON()).toEqual({
          age: 0,
          greeting: 'Hello, Jane.',
          hobby: 'chess',
          name: 'Jane',
          type: 'person'
        })
      )
      .and('JSON.parse(JSON.stringify()) on the draft should equal toJSON()', (_, draft) =>
        expect(JSON.parse(JSON.stringify(draft))).toEqual(draft.toJSON())
      )

      .when('commit() is called', (_, draft) => draft.commit())

      .then('toJSON() on the committable object should return committed values', ({ person }) =>
        expect(person.toJSON()).toEqual({
          age: 0,
          greeting: 'Hello, Jane.',
          hobby: 'chess',
          name: 'Jane',
          type: 'person'
        })
      )
      .and('JSON.parse(JSON.stringify()) on the committable object should equal toJSON()', ({ person }) =>
        expect(JSON.parse(JSON.stringify(person))).toEqual(person.toJSON())
      );
  },
  facility
);

scenario(
  'Committable without toJSON()',
  bdd => {
    bdd
      .given('a Person named John', () => ({ person: new Person('John') as WithCustomProperties<Person> }))

      .when('draft() is called and changes are made to the draft', ({ person }) => {
        const draft = person.draft() as WithCustomProperties<Draft<Person>>;

        draft.name = 'Jane';
        draft['hobby'] = 'chess';

        return draft;
      })

      .then('JSON.parse(JSON.stringify()) on the committable object should return committed values', ({ person }) =>
        expect(JSON.parse(JSON.stringify(person))).toEqual({ age: 0, name: 'John' })
      )
      .and('JSON.parse(JSON.stringify()) on the draft should return dirty values', (_, draft) =>
        expect(JSON.parse(JSON.stringify(draft))).toEqual({ age: 0, hobby: 'chess', name: 'Jane' })
      )
      .and('JSON.parse(JSON.stringify()) should equal spreading own properties', ({ person }, draft) => {
        expect(JSON.parse(JSON.stringify(person))).toEqual({ ...person });
        expect(JSON.parse(JSON.stringify(draft))).toEqual({ ...draft });
      })

      .when('commit() is called', (_, draft) => draft.commit())

      .then('JSON.parse(JSON.stringify()) on the committable object should return committed values', ({ person }) =>
        expect(JSON.parse(JSON.stringify(person))).toEqual({ age: 0, hobby: 'chess', name: 'Jane' })
      );
  },
  facility
);

scenario(
  'Committable.draft() cannot be modified',
  bdd => {
    bdd
      .given('a Person named John', () => ({ person: new Person('John') }))

      .when.oneOf<() => void>([
        [
          'assigning draft on the committable object',
          ({ person }) =>
            () => {
              // @ts-expect-error draft() is read-only.
              person.draft = () => person.draft();
            }
        ],
        [
          'defining draft on the committable object',
          ({ person }) =>
            () =>
              Object.defineProperty(person, 'draft', { value: () => person.draft() })
        ],
        [
          'deleting draft on the committable object',
          ({ person }) =>
            () =>
              // @ts-expect-error draft() is read-only.
              delete (person as Partial<Person>).draft
        ],
        [
          'assigning draft on the draft',
          ({ person }) =>
            () => {
              const draft = person.draft();

              try {
                (draft as { draft: unknown }).draft = undefined;
              } finally {
                draft.rollback();
              }
            }
        ],
        [
          'assigning Committable.prototype.draft',
          () => () => {
            // @ts-expect-error draft() is read-only.
            Committable.prototype.draft = function () {
              return this.draft();
            };
          }
        ]
      ])

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))
      .and('draft() should still work', ({ person }) => expect(person.draft().rollback()).toBe(person));

    bdd.given
      .oneOf<() => Committable>([
        [
          'a subclass overriding draft()',
          () => {
            class Overridden extends Committable {
              // @ts-expect-error draft() cannot be overridden.
              override draft(): Draft<this> {
                // @ts-expect-error draft() is not accessible via super.
                return super.draft();
              }
            }

            return () => new Overridden();
          }
        ],
        [
          'a subclass declaring draft as a field',
          () => {
            class Overridden extends Committable {
              // @ts-expect-error: overriding method with a property.
              draft = (() => undefined) as unknown as Committable['draft'];
            }

            return () => new Overridden();
          }
        ]
      ])

      .when('constructed', construct => () => construct())

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError));
  },
  facility
);

scenario(
  'Committable with dangerous names',
  bdd => {
    bdd.given
      .oneOf<{ key: string; person: Person }>(
        ['__proto__', 'constructor', 'prototype', 'hasOwnProperty', '__defineGetter__'].map(
          key => [`a Person and the key ${JSON.stringify(key)}`, () => ({ key, person: new Person('John') })] as const
        )
      )

      .when.oneOf<() => void>([
        [
          'setting it on the committable object',
          ({ key, person }) =>
            () =>
              ((person as WithCustomProperties<Person>)[key] = {})
        ],
        [
          'defining it on the committable object',
          ({ key, person }) =>
            () =>
              Object.defineProperty(person, key, { value: {} })
        ],
        [
          'deleting it on the committable object',
          ({ key, person }) =>
            () =>
              delete (person as WithCustomProperties<Person>)[key]
        ],
        [
          'setting it on the draft',
          ({ key, person }) =>
            () => {
              const draft = person.draft();

              try {
                (draft as WithCustomProperties<Draft<Person>>)[key] = {};
              } finally {
                draft.rollback();
              }
            }
        ],
        [
          'defining it on the draft',
          ({ key, person }) =>
            () => {
              const draft = person.draft();

              try {
                Object.defineProperty(draft, key, { value: {} });
              } finally {
                draft.rollback();
              }
            }
        ],
        [
          'deleting it on the draft',
          ({ key, person }) =>
            () => {
              const draft = person.draft();

              try {
                delete (draft as WithCustomProperties<Draft<Person>>)[key];
              } finally {
                draft.rollback();
              }
            }
        ]
      ])

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))
      .and('should not change the prototype', ({ person }) => {
        expect(Object.getPrototypeOf(person)).toBe(Person.prototype);
        expect(person.constructor).toBe(Person);
      })
      .and('should not pollute Object.prototype', () => {
        expect(Object.prototype).not.toHaveProperty('name');
        expect(Object.getPrototypeOf(Object.prototype)).toBeNull();
      });

    bdd
      .given('a Person named John', () => ({ person: new Person('John') }))

      .when.oneOf<() => void>([
        [
          'Object.setPrototypeOf() is called on the committable object',
          ({ person }) =>
            () =>
              Object.setPrototypeOf(person, {})
        ],
        [
          'Object.setPrototypeOf() is called on the draft',
          ({ person }) =>
            () => {
              const draft = person.draft();

              try {
                Object.setPrototypeOf(draft, {});
              } finally {
                draft.rollback();
              }
            }
        ]
      ])

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))
      .and('should not change the prototype', ({ person }) =>
        expect(Object.getPrototypeOf(person)).toBe(Person.prototype)
      );
  },
  facility
);

scenario(
  'Draft.commit() and Draft.rollback() cannot be modified',
  bdd => {
    bdd.given
      .oneOf<{ key: 'commit' | 'rollback'; person: Person }>(
        (['commit', 'rollback'] as const).map(
          key => [`a Person and the key ${JSON.stringify(key)}`, () => ({ key, person: new Person('John') })] as const
        )
      )

      .when('draft() is called', ({ person }) => person.draft())

      .then('setting it should throw TypeError', ({ key, person }, draft) =>
        expect(() => {
          // @ts-expect-error commit() and rollback() of the draft are read-only.
          (draft as WithCustomProperties<Draft<Person>>)[key] = () => person;
        }).toThrow(TypeError)
      )
      .and('defining it should throw TypeError', ({ key }, draft) =>
        expect(() => Object.defineProperty(draft, key, { value: () => undefined })).toThrow(TypeError)
      )
      .and('deleting it should throw TypeError', ({ key }, draft) =>
        expect(() => delete (draft as WithCustomProperties<Draft<Person>>)[key]).toThrow(TypeError)
      )
      .and('it should still work', ({ key, person }, draft) => {
        expect(() => {
          // @ts-expect-error commit() and rollback() of the draft are read-only.
          (draft as WithCustomProperties<Draft<Person>>)[key] = () => person;
        }).toThrow(TypeError);
        expect(draft[key]()).toBe(person);
      });
  },
  facility
);

scenario(
  'Committable with commit and rollback',
  bdd => {
    bdd.given
      .oneOf<{ key: 'commit' | 'rollback'; person: WithCustomProperties<Person> }>(
        (['commit', 'rollback'] as const).map(
          key =>
            [
              `a Person and the key ${JSON.stringify(key)}`,
              () => ({ key, person: new Person('John') as WithCustomProperties<Person> })
            ] as const
        )
      )

      .when.oneOf<() => unknown>([
        [
          'setting it on the committable object',
          ({ key, person }) =>
            () =>
              // @ts-expect-error commit and rollback are not available on the committable object.
              (person[key] = () => person)
        ],
        [
          'defining it on the committable object',
          ({ key, person }) =>
            () =>
              Object.defineProperty(person, key, { value: () => person })
        ],
        [
          'deleting it on the committable object',
          ({ key, person }) =>
            () =>
              delete person[key]
        ]
      ])

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))
      .and('getting it should return undefined', ({ key, person }) => expect(person[key]).toBeUndefined())
      .and('should not be in the committable object', ({ key, person }) => expect(key in person).toBe(false))
      .and('should not be enumerable on the committable object', ({ key, person }) => {
        expect(Object.keys(person)).not.toContain(key);
        expect(Reflect.ownKeys(person)).not.toContain(key);
        expect(Object.getOwnPropertyDescriptor(person, key)).toBeUndefined();
        expect(JSON.parse(JSON.stringify(person))).not.toHaveProperty(key);
      })
      .and('should not be enumerable on the draft', ({ key, person }) => {
        const draft = person.draft();

        try {
          expect(Object.keys(draft)).not.toContain(key);
          expect(Reflect.ownKeys(draft)).not.toContain(key);
          expect({ ...draft }).not.toHaveProperty(key);
          expect(JSON.parse(JSON.stringify(draft))).not.toHaveProperty(key);
        } finally {
          draft.rollback();
        }
      });

    bdd.given
      .oneOf<() => unknown>([
        [
          'a subclass declaring commit()',
          () => {
            class WithCommit extends Committable {
              // @ts-expect-error commit and rollback are reserved for the draft.
              commit(): void {}
            }

            return () => new WithCommit();
          }
        ],
        [
          'a subclass declaring rollback as a field',
          () => {
            class WithRollback extends Committable {
              // @ts-expect-error commit and rollback are reserved for the draft.
              rollback = () => undefined;
            }

            return () => new WithRollback();
          }
        ]
      ])

      .when('constructed', construct => () => construct())

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError));
  },
  facility
);

scenario(
  'Committable with initial values',
  bdd => {
    const symbol = Symbol('symbol');

    bdd
      .given('an initial object', () => {
        const initial = { age: 18, name: 'John', [symbol]: 'symbol' };

        Object.defineProperty(initial, 'hidden', { enumerable: false, value: 'hidden' });

        return { initial };
      })

      .when('a Committable is created with the initial object', ({ initial }) => new Committable(initial))

      .then('should have the initial values', (_, committable) => {
        expect(committable.age).toBe(18);
        expect(committable.name).toBe('John');
        expect(committable[symbol]).toBe('symbol');
      })
      .and('should not have non-enumerable properties of the initial object', (_, committable) =>
        expect('hidden' in committable).toBe(false)
      )
      .and('should enumerate the initial values', (_, committable) => {
        expect(Object.keys(committable)).toEqual(['age', 'name']);
        expect(JSON.parse(JSON.stringify(committable))).toEqual({ age: 18, name: 'John' });
      })
      .and('should not reference the initial object', ({ initial }, committable) => {
        initial.name = 'Jane';

        expect(committable.name).toBe('John');
      })
      .and('should draft and commit the initial values', (_, committable) => {
        const draft = committable.draft();

        draft.age = 19;

        expect(committable.age).toBe(18);
        expect(draft.commit()).toBe(committable);
        expect(committable.age).toBe(19);
      })
      .and('should draft and rollback the initial values', (_, committable) => {
        const draft = committable.draft();

        draft.name = 'Jane';

        expect(draft.rollback()).toBe(committable);
        expect(committable.name).toBe('John');
      });

    bdd
      .given('a subclass passing initial values to super()', () => {
        class Pet extends Committable<{ kind: string }> {
          constructor(kind: string) {
            super({ kind });
          }

          name = 'Fluffy';
        }

        return { pet: new Pet('cat') };
      })

      .when('draft() is called and changes are made to the draft', ({ pet }) => {
        const draft = pet.draft();

        draft.kind = 'dog';
        draft.name = 'Rex';

        return draft;
      })

      .then('should clean read on the committable object', ({ pet }) => {
        expect(pet.kind).toBe('cat');
        expect(pet.name).toBe('Fluffy');
      })
      .and('should commit the changes', ({ pet }, draft) => {
        draft.commit();

        expect(pet.kind).toBe('dog');
        expect(pet.name).toBe('Rex');
      });

    bdd.given
      .oneOf<object>([
        ['an initial object with "__proto__"', () => JSON.parse('{"__proto__":{"polluted":true}}')],
        ['an initial object with "constructor"', () => ({ constructor: 'constructor' })],
        ['an initial object with "draft"', () => ({ draft: 'draft' })],
        ['an initial object with "commit"', () => ({ commit: 'commit' })],
        ['an initial object with "rollback"', () => ({ rollback: 'rollback' })]
      ])

      .when('a Committable is created with the initial object', initial => () => new Committable(initial))

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))
      .and('should not pollute the prototype', () => expect('polluted' in {}).toBe(false));
  },
  facility
);

scenario(
  'Getting draft, commit, and rollback',
  bdd => {
    bdd
      .given('a Person', () => ({ person: new Person('John') }))

      .when('draft() is called', ({ person }) => person.draft())

      .then('Committable.draft should return a function and not be enumerable', ({ person }) => {
        expect(typeof person.draft).toBe('function');
        expect('draft' in person).toBe(true);
        expect(Object.keys(person)).not.toContain('draft');
        expect({ ...person }).not.toHaveProperty('draft');
      })
      .and('Committable.commit and Committable.rollback should return undefined', ({ person }) => {
        expect(person.commit).toBeUndefined();
        expect(person.rollback).toBeUndefined();
        expect('commit' in person).toBe(false);
        expect('rollback' in person).toBe(false);
        expect(Object.keys(person)).not.toContain('commit');
        expect(Object.keys(person)).not.toContain('rollback');
      })
      .and('Draft.commit and Draft.rollback should return a function and not be enumerable', (_, draft) => {
        expect(typeof draft.commit).toBe('function');
        expect(typeof draft.rollback).toBe('function');
        expect('commit' in draft).toBe(true);
        expect('rollback' in draft).toBe(true);
        expect(Object.keys(draft)).not.toContain('commit');
        expect(Object.keys(draft)).not.toContain('rollback');
        expect({ ...draft }).not.toHaveProperty('commit');
        expect({ ...draft }).not.toHaveProperty('rollback');
      })
      .and('Draft.draft should return undefined', (_, draft) => {
        expect(draft.draft).toBeUndefined();
        expect('draft' in draft).toBe(false);
        expect(Object.keys(draft)).not.toContain('draft');
        expect(Object.getOwnPropertyDescriptor(draft, 'draft')).toBeUndefined();
      });
  },
  facility
);

scenario(
  'Committable with property attributes',
  bdd => {
    bdd
      .given('a committable object with custom property', () => ({ committable: new Committable({ value: 1 }) }))

      .when('Object.preventExtensions() is called', ({ committable }) => {
        try {
          Object.preventExtensions(committable);
        } catch (error) {
          return error;
        }

        return undefined;
      })

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))
      .and('should be extensible', ({ committable }) => expect(Object.isExtensible(committable)).toBe(true))
      .and('should enumerate the custom property', ({ committable }) =>
        expect(Object.keys(committable)).toEqual(['value'])
      );

    bdd
      .given('a Person with a non-enumerable writable property "secret"', () => {
        const person = new Person('John');

        Object.defineProperty(person, 'secret', { configurable: true, enumerable: false, value: 'a', writable: true });

        return { person: person as WithCustomProperties<Person> };
      })

      .when('"secret" is set on the draft', ({ person }) => {
        const draft = person.draft();

        draft['secret'] = 'b';

        return draft;
      })

      .then('should dirty read on the draft', (_, draft) => expect(draft['secret']).toBe('b'))
      .and('should not be enumerable on the draft', (_, draft) => {
        expect(Object.keys(draft)).not.toContain('secret');
        expect(JSON.parse(JSON.stringify(draft))).not.toHaveProperty('secret');
      })

      .when('commit() is called', (_, draft) => draft.commit())

      .then('should commit the value', ({ person }) => expect(person['secret']).toBe('b'))
      .and('should not be enumerable on the committable object', ({ person }) => {
        expect(Object.keys(person)).not.toContain('secret');
        expect(JSON.parse(JSON.stringify(person))).not.toHaveProperty('secret');
      });

    bdd
      .given('a Person with a non-configurable property "id"', () => {
        const person = new Person('John');

        Object.defineProperty(person, 'id', { configurable: false, enumerable: true, value: 1, writable: true });

        return { person: person as WithCustomProperties<Person> };
      })

      .when('"id" is deleted on the draft', ({ person }) => {
        const draft = person.draft();

        try {
          delete draft['id'];
        } catch (error) {
          return { draft, error };
        }

        return { draft, error: undefined };
      })

      .then('should throw', (_, { error }) => expect(error).toBeInstanceOf(TypeError))
      .and('should keep the property on the draft', (_, { draft }) => expect(draft['id']).toBe(1))

      .when('commit() is called', (_, { draft }) => draft.commit())

      .then('should keep the property on the committable object', ({ person }) => expect(person['id']).toBe(1));

    for (const [name, descriptor] of [
      ['non-enumerable', { configurable: true, enumerable: false, value: 3, writable: true }],
      ['non-writable', { configurable: true, enumerable: true, value: 3, writable: false }],
      ['non-configurable', { configurable: false, enumerable: true, value: 3, writable: true }]
    ] as const) {
      bdd
        .given('a Person', () => ({ person: new Person('John') as WithCustomProperties<Person> }))

        .when(`a ${name} property is defined on the draft`, ({ person }) => {
          const draft = person.draft();

          try {
            Object.defineProperty(draft, 'extra', descriptor);
          } catch (error) {
            return { draft, error };
          }

          return { draft, error: undefined };
        })

        .then('should throw', (_, { error }) => expect(error).toBeInstanceOf(TypeError))
        .and('should not save to the overlay', (_, { draft }) => expect('extra' in draft).toBe(false))

        .when('commit() is called', (_, { draft }) => draft.commit())

        .then('should not commit the property', ({ person }) => expect('extra' in person).toBe(false));
    }

    bdd
      .given('a Person', () => ({ person: new Person('John') as WithCustomProperties<Person> }))

      .when('a property is defined on the draft with default attributes', ({ person }) => {
        const draft = person.draft();

        Object.defineProperty(draft, 'extra', { configurable: true, enumerable: true, value: 3, writable: true });

        return draft;
      })

      .then('should dirty read on the draft', (_, draft) => expect(draft['extra']).toBe(3))

      .when('commit() is called', (_, draft) => draft.commit())

      .then('should commit the property', ({ person }) => {
        expect(person['extra']).toBe(3);
        expect(Object.getOwnPropertyDescriptor(person, 'extra')).toEqual({
          configurable: true,
          enumerable: true,
          value: 3,
          writable: true
        });
      });
  },
  facility
);
