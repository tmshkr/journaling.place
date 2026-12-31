#!/usr/bin/env node
// Copies installed packages, with all the packages that they need, to a
// node_modules directory that works without pnpm's links.
//
//   scripts/copy-packages.mjs <target node_modules> <package>...
import { cpSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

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

  const nearer = places.slice(
    places.findIndex((place) => join(place, name) === path),
  );
  for (const dependency of findDependencies({ name, source })) {
    copyPackage({
      ...dependency,
      places: [join(path, "node_modules"), ...nearer],
    });
  }
}

/** The packages that one needs, which pnpm keeps beside it. */
function findDependencies({ name, source }) {
  const { dependencies, optionalDependencies } = JSON.parse(
    readFileSync(join(source, "package.json"), "utf8"),
  );
  const found = [];
  for (const dependency of Object.keys({
    ...dependencies,
    ...optionalDependencies,
  })) {
    // Copied with it.
    if (existsSync(join(source, "node_modules", dependency))) continue;
    const link = join(source.slice(0, -name.length), dependency);
    if (existsSync(link)) {
      found.push({ name: dependency, source: realpathSync(link) });
    } else if (!optionalDependencies?.[dependency]) {
      throw new Error(`${name} needs ${dependency}, which isn't installed`);
    }
  }
  return found;
}

/**
 * Throws if a copied package would load another version than it does here: one
 * that was copied later can be nearer than the one that it was to use.
 */
function checkCopies() {
  for (const [path, source] of copied) {
    const name = path.split(`${sep}node_modules${sep}`).at(-1);
    for (const dependency of findDependencies({ name, source })) {
      let directory = path;
      let loaded;
      while (!loaded && directory !== dirname(directory)) {
        loaded = copied.get(join(directory, "node_modules", dependency.name));
        directory = dirname(directory);
      }
      if (loaded !== dependency.source) {
        throw new Error(`${path} would load a wrong ${dependency.name}`);
      }
    }
  }
}

for (const name of names) {
  copyPackage({
    name,
    source: join("node_modules", name),
    places: [resolve(target)],
  });
}
checkCopies();
