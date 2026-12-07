/* rustplusplus shim: uuid/v4 on crypto.randomUUID. */
module.exports = () => require('node:crypto').randomUUID();
