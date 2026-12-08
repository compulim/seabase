/** `Date` which cannot be modified via its setters, e.g. `setTime()`. */
class FrozenDate extends Date {}

for (const name of Object.getOwnPropertyNames(Date.prototype)) {
  name.startsWith('set') &&
    Object.defineProperty(FrozenDate.prototype, name, {
      value: function () {
        throw new TypeError('Date is frozen and cannot be modified');
      }
    });
}

Object.freeze(FrozenDate.prototype);

export default FrozenDate;
