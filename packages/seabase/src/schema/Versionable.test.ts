import { expect } from 'expect';
import { beforeEach, describe, test } from 'node:test';
import { Versionable } from './Versionable.ts';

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

describe('Versionable', () => {
  let person: Person;

  beforeEach(() => {
    person = new Person('John');
  });

  test('should be an instance of the class', () => {
    expect(person).toBeInstanceOf(Person);
    expect(person).toBeInstanceOf(Versionable);
    expect(person.edit()).toBeInstanceOf(Person);
  });

  test('should allow writes outside of edit', () => {
    person.age = 10;

    expect(person.age).toBe(10);
  });

  describe('when editing', () => {
    let editable: ReturnType<Person['edit']>;

    beforeEach(() => {
      editable = person.edit();
      editable.name = 'Jane';
      editable.birthday();
    });

    test('should dirty read on the editable object', () => {
      expect(editable.name).toBe('Jane');
      expect(editable.age).toBe(1);
      expect(editable.greeting).toBe('Hello, Jane.');
    });

    test('should clean read on the original object', () => {
      expect(person.name).toBe('John');
      expect(person.age).toBe(0);
      expect(person.greeting).toBe('Hello, John.');
    });

    test('should be read-only on the original object', () => {
      expect(() => {
        person.name = 'Joe';
      }).toThrow(TypeError);
      expect(() => person.birthday()).toThrow(TypeError);
    });

    test('should throw when calling edit() again', () => expect(() => person.edit()).toThrow(TypeError));

    test('should call setter with the editable object', () => {
      editable.nickname = 'JJ';

      expect(editable.name).toBe('JJ');
      expect(person.name).toBe('John');
    });

    test('should list keys with changes', () => {
      expect({ ...editable }).toEqual({ age: 1, name: 'Jane' });
      expect({ ...person }).toEqual({ age: 0, name: 'John' });
    });

    describe('when committed', () => {
      let result: Person;

      beforeEach(() => {
        result = editable.commit();
      });

      test('should return the original object', () => expect(result).toBe(person));

      test('should apply changes to the original object', () => {
        expect(person.name).toBe('Jane');
        expect(person.age).toBe(1);
        expect(person.greeting).toBe('Hello, Jane.');
      });

      test('should not allow using the editable object', () => {
        expect(() => editable.name).toThrow(TypeError);
        expect(() => {
          editable.name = 'Joe';
        }).toThrow(TypeError);
      });

      test('should reuse the editable object on next edit', () => {
        const nextEditable = person.edit();

        expect(nextEditable).toBe(editable);
        expect(nextEditable.name).toBe('Jane');
      });
    });

    describe('when rolled back', () => {
      let result: Person;

      beforeEach(() => {
        result = editable.rollback();
      });

      test('should return the original object', () => expect(result).toBe(person));

      test('should not apply changes to the original object', () => {
        expect(person.name).toBe('John');
        expect(person.age).toBe(0);
      });

      test('should reset the editable object on next edit', () => {
        const nextEditable = person.edit();

        expect(nextEditable.name).toBe('John');
        expect(nextEditable.age).toBe(0);
      });
    });
  });

  describe('custom properties', () => {
    let custom: Record<string, unknown>;

    beforeEach(() => {
      const editable = person.edit() as ReturnType<Person['edit']> & Record<string, unknown>;

      editable['hobby'] = 'chess';

      expect(editable['hobby']).toBe('chess');
      expect('hobby' in editable).toBe(true);
      expect('hobby' in person).toBe(false);

      editable.commit();

      custom = person as unknown as Record<string, unknown>;
    });

    test('should be committed', () => {
      expect(custom['hobby']).toBe('chess');
      expect('hobby' in person).toBe(true);
      expect(Object.keys(person)).toEqual(['age', 'name', 'hobby']);
    });

    test('should be saved outside of the object', () =>
      expect(Reflect.ownKeys(Object.getPrototypeOf(person))).not.toContain('hobby'));

    test('should be deletable', () => {
      const editable = person.edit() as ReturnType<Person['edit']> & Record<string, unknown>;

      delete editable['hobby'];

      expect(editable['hobby']).toBeUndefined();
      expect('hobby' in editable).toBe(false);
      expect(custom['hobby']).toBe('chess');

      editable.commit();

      expect(custom['hobby']).toBeUndefined();
      expect('hobby' in person).toBe(false);
    });
  });

  test('should delete declared member on commit', () => {
    const editable = person.edit() as Partial<ReturnType<Person['edit']>>;

    delete editable.age;

    expect(editable.age).toBeUndefined();
    expect(person.age).toBe(0);

    editable.commit?.();

    expect('age' in person).toBe(false);
  });
});
