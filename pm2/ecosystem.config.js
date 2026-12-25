// What pm2 loads: the production ecosystem, written in TypeScript in ./ecosystem.config.ts. Node
// strips its types as it requires it, so there is no build step. pm2 itself only reads .js, .cjs,
// .mjs and .json configs.
module.exports = require('./ecosystem.config.ts').default;
