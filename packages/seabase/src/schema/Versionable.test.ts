import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Versionable, type Amendment } from './Versionable.ts';

const facility = { afterEach, beforeEach, describe, it };

class Person extends Versionable {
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
  'Versionable amend/commit/rollback',
  bdd => {
    const amending = bdd
      .given('a Person named John', () => ({ person: new Person('John') }))

      .when('amend() is called and changes are made to the amendment', ({ person }) => {
        const amendment = person.amend();

        amendment.name = 'Jane';
        amendment.birthday();

        return amendment;
      })

      .then('the versionable object should be an instance of Person', ({ person }) => {
        expect(person).toBeInstanceOf(Person);
        expect(person).toBeInstanceOf(Versionable);
      })
      .and('the amendment should be an instance of Person', (_, amendment) => expect(amendment).toBeInstanceOf(Person))
      .and('should dirty read on the amendment', (_, amendment) => {
        expect(amendment.name).toBe('Jane');
        expect(amendment.age).toBe(1);
      })
      .and('getters should dirty read on the amendment', (_, amendment) =>
        expect(amendment.greeting).toBe('Hello, Jane.')
      )
      .and('should clean read on the versionable object', ({ person }) => {
        expect(person.name).toBe('John');
        expect(person.age).toBe(0);
        expect(person.greeting).toBe('Hello, John.');
      })
      .and('the versionable object should be read-only', ({ person }) => {
        expect(() => {
          person.name = 'Joe';
        }).toThrow(TypeError);
        expect(() => person.birthday()).toThrow(TypeError);
      })
      .and('calling amend() again should throw', ({ person }) => expect(() => person.amend()).toThrow(TypeError))
      .and('calling amend() on the amendment should throw', (_, amendment) =>
        expect(() => amendment.amend()).toThrow(TypeError)
      )
      .and('should enumerate changes on the amendment', (_, amendment) =>
        expect({ ...amendment }).toEqual({ age: 1, name: 'Jane' })
      )
      .and('should enumerate committed values on the versionable object', ({ person }) =>
        expect({ ...person }).toEqual({ age: 0, name: 'John' })
      );

    amending
      .when('a setter is called on the amendment', (_, amendment) => {
        amendment.nickname = 'JJ';

        return amendment;
      })

      .then('should save changes from the setter to the overlay', (_, amendment) => expect(amendment.name).toBe('JJ'))
      .and('should clean read on the versionable object', ({ person }) => expect(person.name).toBe('John'));

    amending
      .when('commit() is called', (_, amendment) => ({ amendment, result: amendment.commit() }))

      .then('should return the versionable object', ({ person }, { result }) => expect(result).toBe(person))
      .and('should apply changes to the versionable object', ({ person }) => {
        expect(person.name).toBe('Jane');
        expect(person.age).toBe(1);
        expect(person.greeting).toBe('Hello, Jane.');
      })
      .and('the amendment should not be usable', (_, { amendment }) => {
        expect(() => amendment.name).toThrow(TypeError);
        expect(() => {
          amendment.name = 'Joe';
        }).toThrow(TypeError);
      })

      .when('amend() is called again', ({ person }, { amendment }) => ({ amendment, nextAmendment: person.amend() }))

      .then('should reuse the amendment', (_, { amendment, nextAmendment }) => expect(nextAmendment).toBe(amendment))
      .and('should read committed values', (_, { nextAmendment }) => {
        expect(nextAmendment.name).toBe('Jane');
        expect(nextAmendment.age).toBe(1);
      });

    amending
      .when('rollback() is called', (_, amendment) => amendment.rollback())

      .then('should return the versionable object', ({ person }, result) => expect(result).toBe(person))
      .and('should not apply changes to the versionable object', ({ person }) => {
        expect(person.name).toBe('John');
        expect(person.age).toBe(0);
      })

      .when('amend() is called again', ({ person }) => person.amend())

      .then('should not have any changes', (_, amendment) => {
        expect(amendment.name).toBe('John');
        expect(amendment.age).toBe(0);
      });
  },
  facility
);

scenario(
  'Versionable with custom properties',
  bdd => {
    bdd
      .given('a Person named John', () => ({ person: new Person('John') as WithCustomProperties<Person> }))

      .when('a custom property is set on the amendment', ({ person }) => {
        const amendment = person.amend() as WithCustomProperties<Amendment<Person>>;

        amendment['hobby'] = 'chess';

        return amendment;
      })

      .then('should dirty read on the amendment', (_, amendment) => {
        expect(amendment['hobby']).toBe('chess');
        expect('hobby' in amendment).toBe(true);
      })
      .and('should clean read on the versionable object', ({ person }) => {
        expect(person['hobby']).toBeUndefined();
        expect('hobby' in person).toBe(false);
      })

      .when('commit() is called', (_, amendment) => amendment.commit())

      .then('should apply the custom property to the versionable object', ({ person }) => {
        expect(person['hobby']).toBe('chess');
        expect('hobby' in person).toBe(true);
      })
      .and('should enumerate the custom property', ({ person }) =>
        expect(Object.keys(person)).toEqual(['age', 'name', 'hobby'])
      )
      .and('should serialize the custom property', ({ person }) =>
        expect(JSON.parse(JSON.stringify(person))).toEqual({ age: 0, hobby: 'chess', name: 'John' })
      )

      .when('the custom property is deleted on the amendment', ({ person }) => {
        const amendment = person.amend() as WithCustomProperties<Amendment<Person>>;

        delete amendment['hobby'];

        return amendment;
      })

      .then('should be deleted on the amendment', (_, amendment) => {
        expect(amendment['hobby']).toBeUndefined();
        expect('hobby' in amendment).toBe(false);
      })
      .and('should not be deleted on the versionable object', ({ person }) => expect(person['hobby']).toBe('chess'))

      .when('commit() is called', (_, amendment) => amendment.commit())

      .then('should be deleted on the versionable object', ({ person }) => {
        expect(person['hobby']).toBeUndefined();
        expect('hobby' in person).toBe(false);
      });
  },
  facility
);

scenario(
  'Versionable deleting a declared member',
  bdd => {
    bdd
      .given('a Person named John', () => ({ person: new Person('John') }))

      .when('a declared member is deleted on the amendment', ({ person }) => {
        const amendment = person.amend() as Partial<Amendment<Person>> & Pick<Amendment<Person>, 'commit'>;

        delete amendment.age;

        return amendment;
      })

      .then('should be deleted on the amendment', (_, amendment) => expect(amendment.age).toBeUndefined())
      .and('should not be deleted on the versionable object', ({ person }) => expect(person.age).toBe(0))

      .when('commit() is called', (_, amendment) => amendment.commit())

      .then('should be deleted on the versionable object', ({ person }) => expect('age' in person).toBe(false));
  },
  facility
);

scenario(
  'Versionable with toJSON() declared in userland',
  bdd => {
    bdd
      .given('a SerializablePerson named John', () => ({
        person: new SerializablePerson('John') as WithCustomProperties<SerializablePerson>
      }))

      .when('amend() is called and changes are made to the amendment', ({ person }) => {
        const amendment = person.amend() as WithCustomProperties<Amendment<SerializablePerson>>;

        amendment.name = 'Jane';
        amendment['hobby'] = 'chess';

        return amendment;
      })

      .then('toJSON() on the versionable object should return committed values', ({ person }) =>
        expect(person.toJSON()).toEqual({ age: 0, greeting: 'Hello, John.', name: 'John', type: 'person' })
      )
      .and('JSON.parse(JSON.stringify()) on the versionable object should equal toJSON()', ({ person }) =>
        expect(JSON.parse(JSON.stringify(person))).toEqual(person.toJSON())
      )
      .and('toJSON() on the amendment should return dirty values', (_, amendment) =>
        expect(amendment.toJSON()).toEqual({
          age: 0,
          greeting: 'Hello, Jane.',
          hobby: 'chess',
          name: 'Jane',
          type: 'person'
        })
      )
      .and('JSON.parse(JSON.stringify()) on the amendment should equal toJSON()', (_, amendment) =>
        expect(JSON.parse(JSON.stringify(amendment))).toEqual(amendment.toJSON())
      )

      .when('commit() is called', (_, amendment) => amendment.commit())

      .then('toJSON() on the versionable object should return committed values', ({ person }) =>
        expect(person.toJSON()).toEqual({
          age: 0,
          greeting: 'Hello, Jane.',
          hobby: 'chess',
          name: 'Jane',
          type: 'person'
        })
      )
      .and('JSON.parse(JSON.stringify()) on the versionable object should equal toJSON()', ({ person }) =>
        expect(JSON.parse(JSON.stringify(person))).toEqual(person.toJSON())
      );
  },
  facility
);

scenario(
  'Versionable without toJSON()',
  bdd => {
    bdd
      .given('a Person named John', () => ({ person: new Person('John') as WithCustomProperties<Person> }))

      .when('amend() is called and changes are made to the amendment', ({ person }) => {
        const amendment = person.amend() as WithCustomProperties<Amendment<Person>>;

        amendment.name = 'Jane';
        amendment['hobby'] = 'chess';

        return amendment;
      })

      .then('JSON.parse(JSON.stringify()) on the versionable object should return committed values', ({ person }) =>
        expect(JSON.parse(JSON.stringify(person))).toEqual({ age: 0, name: 'John' })
      )
      .and('JSON.parse(JSON.stringify()) on the amendment should return dirty values', (_, amendment) =>
        expect(JSON.parse(JSON.stringify(amendment))).toEqual({ age: 0, hobby: 'chess', name: 'Jane' })
      )
      .and('JSON.parse(JSON.stringify()) should equal spreading own properties', ({ person }, amendment) => {
        expect(JSON.parse(JSON.stringify(person))).toEqual({ ...person });
        expect(JSON.parse(JSON.stringify(amendment))).toEqual({ ...amendment });
      })

      .when('commit() is called', (_, amendment) => amendment.commit())

      .then('JSON.parse(JSON.stringify()) on the versionable object should return committed values', ({ person }) =>
        expect(JSON.parse(JSON.stringify(person))).toEqual({ age: 0, hobby: 'chess', name: 'Jane' })
      );
  },
  facility
);

scenario(
  'Versionable.amend() cannot be modified',
  bdd => {
    bdd
      .given('a Person named John', () => ({ person: new Person('John') }))

      .when.oneOf<() => void>([
        [
          'assigning amend on the versionable object',
          ({ person }) =>
            () => {
              person.amend = () => person.amend();
            }
        ],
        [
          'defining amend on the versionable object',
          ({ person }) =>
            () =>
              Object.defineProperty(person, 'amend', { value: () => person.amend() })
        ],
        [
          'deleting amend on the versionable object',
          ({ person }) =>
            () =>
              delete (person as Partial<Person>).amend
        ],
        [
          'assigning amend on the amendment',
          ({ person }) =>
            () => {
              const amendment = person.amend();

              try {
                (amendment as { amend: unknown }).amend = undefined;
              } finally {
                amendment.rollback();
              }
            }
        ],
        [
          'assigning Versionable.prototype.amend',
          () => () => {
            Versionable.prototype.amend = function () {
              return this.amend();
            };
          }
        ]
      ])

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))
      .and('amend() should still work', ({ person }) => expect(person.amend().rollback()).toBe(person));

    bdd.given
      .oneOf<() => Versionable>([
        [
          'a subclass overriding amend()',
          () => {
            class Overridden extends Versionable {
              override amend(): Amendment<this> {
                return super.amend();
              }
            }

            return () => new Overridden();
          }
        ],
        [
          'a subclass declaring amend as a field',
          () => {
            class Overridden extends Versionable {
              // @ts-expect-error: overriding method with a property.
              amend = (() => undefined) as unknown as Versionable['amend'];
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
  'Versionable with dangerous names',
  bdd => {
    bdd.given
      .oneOf<{ key: string; person: Person }>(
        ['__proto__', 'constructor', 'prototype', 'hasOwnProperty', '__defineGetter__'].map(
          key => [`a Person and the key ${JSON.stringify(key)}`, () => ({ key, person: new Person('John') })] as const
        )
      )

      .when.oneOf<() => void>([
        [
          'setting it on the versionable object',
          ({ key, person }) =>
            () =>
              ((person as WithCustomProperties<Person>)[key] = {})
        ],
        [
          'defining it on the versionable object',
          ({ key, person }) =>
            () =>
              Object.defineProperty(person, key, { value: {} })
        ],
        [
          'deleting it on the versionable object',
          ({ key, person }) =>
            () =>
              delete (person as WithCustomProperties<Person>)[key]
        ],
        [
          'setting it on the amendment',
          ({ key, person }) =>
            () => {
              const amendment = person.amend();

              try {
                (amendment as WithCustomProperties<Amendment<Person>>)[key] = {};
              } finally {
                amendment.rollback();
              }
            }
        ],
        [
          'defining it on the amendment',
          ({ key, person }) =>
            () => {
              const amendment = person.amend();

              try {
                Object.defineProperty(amendment, key, { value: {} });
              } finally {
                amendment.rollback();
              }
            }
        ],
        [
          'deleting it on the amendment',
          ({ key, person }) =>
            () => {
              const amendment = person.amend();

              try {
                delete (amendment as WithCustomProperties<Amendment<Person>>)[key];
              } finally {
                amendment.rollback();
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
          'Object.setPrototypeOf() is called on the versionable object',
          ({ person }) =>
            () =>
              Object.setPrototypeOf(person, {})
        ],
        [
          'Object.setPrototypeOf() is called on the amendment',
          ({ person }) =>
            () => {
              const amendment = person.amend();

              try {
                Object.setPrototypeOf(amendment, {});
              } finally {
                amendment.rollback();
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
