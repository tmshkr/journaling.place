#!/usr/bin/env node
// Copies installed packages, with all the packages that they need, to a
// node_modules directory that works without pnpm's links.
//
//   scripts/copy-packages.mjs <target node_modules> <package>...
import { cpSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const [target, ...names] = process.argv.slice(2);
/** What has been copied: the source of each target directory. */
const copied = new Map();

/**
 * @param {object} options
 * @param {string} options.name
 * @param {string} options.source Its directory, or a link to it.
 * @param {string[]} options.places The node_modules directories that the package
 *   which needs it looks in, from the nearest to the outermost.
 */
function copyPackage({ name, source, places }) {
  source = realpathSync(source);
  const found = places
    .map((place) => join(place, name))
    .find((path) => copied.has(path));
  if (found && copied.get(found) === source) return;

  // All share the outermost directory, unless it has another version.
  const path = join(found ? places[0] : places.at(-1), name);
  if (copied.has(path)) throw new Error(`${path} would need two versions`);
  copied.set(path, source);
  cpSync(source, path, {
    recursive: true,
    dereference: true,
    filter: (file) => basename(file) !== ".bin",
  });

  const { dependencies, optionalDependencies } = JSON.parse(
    readFileSync(join(source, "package.json"), "utf8"),
  );
  // pnpm keeps a package's dependencies beside it.
  const siblings = source.slice(0, -name.length);
  const nearer = places.slice(
    places.findIndex((place) => join(place, name) === path),
  );
  for (const dependency of Object.keys({
    ...dependencies,
    ...optionalDependencies,
  })) {
    if (existsSync(join(source, "node_modules", dependency))) continue; // Copied with it.
    const from = join(siblings, dependency);
    if (!existsSync(from)) {
      // One for another platform.
      if (optionalDependencies?.[dependency]) continue;
      throw new Error(`${name} needs ${dependency}, which isn't installed`);
    }
    copyPackage({
      name: dependency,
      source: from,
      places: [join(path, "node_modules"), ...nearer],
    });
  }
}

for (const name of names) {
  copyPackage({
    name,
    source: join("node_modules", name),
    places: [resolve(target)],
  });
}
