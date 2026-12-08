import { scenario } from '@testduet/given-when-then';
import { expect } from 'expect';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { inspect } from 'node:util';
import { createFrozenDate, isFrozenDate } from './FrozenDate.ts';

const facility = { afterEach, beforeEach, describe, it };

const TIME = Date.UTC(2000, 0, 2, 3, 4, 5, 678);

function captureError(fn: () => void): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }

  return undefined;
}

scenario(
  'FrozenDate behaves like Date',
  bdd => {
    bdd
      .given('a frozen date', () => createFrozenDate(TIME))

      .when('it is read', () => {})

      .then('should be instance of Date', date => expect(date).toBeInstanceOf(Date))
      .and('should be a frozen date', date => expect(isFrozenDate(date)).toBe(true))
      .and('should return time', date => expect(date.getTime()).toBe(TIME))
      .and('should return value', date => expect(date.valueOf()).toBe(TIME))
      .and('should return UTC parts', date => expect(date.getUTCMilliseconds()).toBe(678))
      .and('should return ISO string', date => expect(date.toISOString()).toBe('2000-01-02T03:04:05.678Z'))
      .and('should stringify to JSON', date => expect(JSON.stringify(date)).toBe('"2000-01-02T03:04:05.678Z"'))
      .and('should convert to number', date => expect(+date).toBe(TIME))
      .and('should convert to string', date => expect(`${date}`).toBe(new Date(TIME).toString()))
      .and('should have Date tag', date => expect(Object.prototype.toString.call(date)).toBe('[object Date]'))
      .and('should equal to Date', date => expect(date).toEqual(new Date(TIME)))
      .and('should inspect as Date', date => expect(inspect(date)).toBe(inspect(new Date(TIME))))
      .and('should keep method name', date => expect(date.getTime.name).toBe('getTime'));
  },
  facility
);

scenario(
  'FrozenDate cannot be modified',
  bdd => {
    bdd
      .given('a frozen date', () => createFrozenDate(TIME))

      .when('setTime() is called', date => captureError(() => date.setTime(0)))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))
      .and('should not change', date => expect(date.getTime()).toBe(TIME))

      .when('Date.prototype.setTime() is called', date => captureError(() => Date.prototype.setTime.call(date, 0)))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))
      .and('should not change', date => expect(date.getTime()).toBe(TIME))

      .when('all setters are called', date =>
        Object.getOwnPropertyNames(Date.prototype)
          .filter(name => name.startsWith('set'))
          .map(name =>
            captureError(() =>
              (Date.prototype as unknown as Record<string, (...args: unknown[]) => unknown>)[name]?.call(date, 0)
            )
          )
      )

      .then('should throw', (_, errors) => {
        expect(errors.length).toBeGreaterThan(0);

        for (const error of errors) {
          expect(error).toBeInstanceOf(TypeError);
        }
      })
      .and('should not change', date => expect(date.getTime()).toBe(TIME))

      .when('a method is overridden', date =>
        captureError(() => Object.defineProperty(date, 'getTime', { value: () => 0 }))
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))
      .and('should not change', date => expect(date.getTime()).toBe(TIME))

      .when('a method on the prototype is overridden', date =>
        captureError(() => Object.defineProperty(Object.getPrototypeOf(date), 'getTime', { value: () => 0 }))
      )

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(TypeError))
      .and('should not change', date => expect(date.getTime()).toBe(TIME));
  },
  facility
);

scenario(
  'FrozenDate with invalid time',
  bdd => {
    bdd
      .given('an invalid time', () => NaN)

      .when('a frozen date is created', time => captureError(() => createFrozenDate(time)))

      .then('should throw', (_, error) => expect(error).toBeInstanceOf(RangeError));
  },
  facility
);

scenario(
  'isFrozenDate',
  bdd => {
    bdd
      .given('a Date', () => new Date(TIME))

      .when('checked', date => isFrozenDate(date))

      .then('should return false', (_, result) => expect(result).toBe(false));
  },
  facility
);
