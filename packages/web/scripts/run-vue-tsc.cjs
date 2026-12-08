/**
 * Runs vue-tsc against this package's TypeScript 6 (design §7.3, A1). npm hoists vue-tsc to the
 * repository root, where `require('typescript')` finds the root TypeScript 7, whose package ships
 * no JavaScript compiler API; vue-tsc accepts the tsc path explicitly, so resolve it from here.
 */
const path = require('node:path');

const typeScriptSixTscPath = require.resolve('typescript/lib/tsc', {
  paths: [path.join(__dirname, '..')],
});
require('vue-tsc').run(typeScriptSixTscPath);
