import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Versionable, type Editable } from './Versionable.ts';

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

type WithCustomProperties<T> = T & Record<string, unknown>;

scenario(
  'Versionable edit/commit/rollback',
  bdd => {
    const editing = bdd
      .given('a Person named John', () => ({ person: new Person('John') }))

      .when('edit() is called and changes are made to the editable object', ({ person }) => {
        const editable = person.edit();

        editable.name = 'Jane';
        editable.birthday();

        return editable;
      })

      .then('the versionable object should be an instance of Person', ({ person }) => {
        expect(person).toBeInstanceOf(Person);
        expect(person).toBeInstanceOf(Versionable);
      })
      .and('the editable object should be an instance of Person', (_, editable) =>
        expect(editable).toBeInstanceOf(Person)
      )
      .and('should dirty read on the editable object', (_, editable) => {
        expect(editable.name).toBe('Jane');
        expect(editable.age).toBe(1);
      })
      .and('getters should dirty read on the editable object', (_, editable) =>
        expect(editable.greeting).toBe('Hello, Jane.')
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
      .and('calling edit() again should throw', ({ person }) => expect(() => person.edit()).toThrow(TypeError))
      .and('calling edit() on the editable object should throw', (_, editable) =>
        expect(() => editable.edit()).toThrow(TypeError)
      )
      .and('should enumerate changes on the editable object', (_, editable) =>
        expect({ ...editable }).toEqual({ age: 1, name: 'Jane' })
      )
      .and('should enumerate committed values on the versionable object', ({ person }) =>
        expect({ ...person }).toEqual({ age: 0, name: 'John' })
      );

    editing
      .when('a setter is called on the editable object', (_, editable) => {
        editable.nickname = 'JJ';

        return editable;
      })

      .then('should save changes from the setter to the overlay', (_, editable) => expect(editable.name).toBe('JJ'))
      .and('should clean read on the versionable object', ({ person }) => expect(person.name).toBe('John'));

    editing
      .when('commit() is called', (_, editable) => ({ editable, result: editable.commit() }))

      .then('should return the versionable object', ({ person }, { result }) => expect(result).toBe(person))
      .and('should apply changes to the versionable object', ({ person }) => {
        expect(person.name).toBe('Jane');
        expect(person.age).toBe(1);
        expect(person.greeting).toBe('Hello, Jane.');
      })
      .and('the editable object should not be usable', (_, { editable }) => {
        expect(() => editable.name).toThrow(TypeError);
        expect(() => {
          editable.name = 'Joe';
        }).toThrow(TypeError);
      })

      .when('edit() is called again', ({ person }, { editable }) => ({ editable, nextEditable: person.edit() }))

      .then('should reuse the editable object', (_, { editable, nextEditable }) => expect(nextEditable).toBe(editable))
      .and('should read committed values', (_, { nextEditable }) => {
        expect(nextEditable.name).toBe('Jane');
        expect(nextEditable.age).toBe(1);
      });

    editing
      .when('rollback() is called', (_, editable) => editable.rollback())

      .then('should return the versionable object', ({ person }, result) => expect(result).toBe(person))
      .and('should not apply changes to the versionable object', ({ person }) => {
        expect(person.name).toBe('John');
        expect(person.age).toBe(0);
      })

      .when('edit() is called again', ({ person }) => person.edit())

      .then('should not have any changes', (_, editable) => {
        expect(editable.name).toBe('John');
        expect(editable.age).toBe(0);
      });
  },
  facility
);

scenario(
  'Versionable with custom properties',
  bdd => {
    bdd
      .given('a Person named John', () => ({ person: new Person('John') as WithCustomProperties<Person> }))

      .when('a custom property is set on the editable object', ({ person }) => {
        const editable = person.edit() as WithCustomProperties<Editable<Person>>;

        editable['hobby'] = 'chess';

        return editable;
      })

      .then('should dirty read on the editable object', (_, editable) => {
        expect(editable['hobby']).toBe('chess');
        expect('hobby' in editable).toBe(true);
      })
      .and('should clean read on the versionable object', ({ person }) => {
        expect(person['hobby']).toBeUndefined();
        expect('hobby' in person).toBe(false);
      })

      .when('commit() is called', (_, editable) => editable.commit())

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

      .when('the custom property is deleted on the editable object', ({ person }) => {
        const editable = person.edit() as WithCustomProperties<Editable<Person>>;

        delete editable['hobby'];

        return editable;
      })

      .then('should be deleted on the editable object', (_, editable) => {
        expect(editable['hobby']).toBeUndefined();
        expect('hobby' in editable).toBe(false);
      })
      .and('should not be deleted on the versionable object', ({ person }) => expect(person['hobby']).toBe('chess'))

      .when('commit() is called', (_, editable) => editable.commit())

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

      .when('a declared member is deleted on the editable object', ({ person }) => {
        const editable = person.edit() as Partial<Editable<Person>> & Pick<Editable<Person>, 'commit'>;

        delete editable.age;

        return editable;
      })

      .then('should be deleted on the editable object', (_, editable) => expect(editable.age).toBeUndefined())
      .and('should not be deleted on the versionable object', ({ person }) => expect(person.age).toBe(0))

      .when('commit() is called', (_, editable) => editable.commit())

      .then('should be deleted on the versionable object', ({ person }) => expect('age' in person).toBe(false));
  },
  facility
);

scenario(
  'Versionable.edit() cannot be modified',
  bdd => {
    bdd
      .given('a Person named John', () => ({ person: new Person('John') }))

      .when.oneOf<() => void>([
        [
          'assigning edit on the versionable object',
          ({ person }) =>
            () => {
              person.edit = () => person.edit();
            }
        ],
        [
          'defining edit on the versionable object',
          ({ person }) =>
            () =>
              Object.defineProperty(person, 'edit', { value: () => person.edit() })
        ],
        [
          'deleting edit on the versionable object',
          ({ person }) =>
            () =>
              delete (person as Partial<Person>).edit
        ],
        [
          'assigning edit on the editable object',
          ({ person }) =>
            () => {
              const editable = person.edit();

              try {
                (editable as { edit: unknown }).edit = undefined;
              } finally {
                editable.rollback();
              }
            }
        ],
        [
          'assigning Versionable.prototype.edit',
          () => () => {
            Versionable.prototype.edit = function () {
              return this.edit();
            };
          }
        ]
      ])

      .then('should throw TypeError', (_, fn) => expect(fn).toThrow(TypeError))
      .and('edit() should still work', ({ person }) => expect(person.edit().rollback()).toBe(person));

    bdd.given
      .oneOf<() => Versionable>([
        [
          'a subclass overriding edit()',
          () => {
            class Overridden extends Versionable {
              override edit(): Editable<this> {
                return super.edit();
              }
            }

            return () => new Overridden();
          }
        ],
        [
          'a subclass declaring edit as a field',
          () => {
            class Overridden extends Versionable {
              // @ts-expect-error: overriding method with a property.
              edit = (() => undefined) as unknown as Versionable['edit'];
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
