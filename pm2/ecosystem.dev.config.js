// What pm2 loads: the dev ecosystem, written in TypeScript in ./ecosystem.dev.config.ts. Node
// strips its types as it requires it, so there is no build step. pm2 itself only reads .js, .cjs,
// .mjs and .json configs.
module.exports = require('./ecosystem.dev.config.ts').default;
