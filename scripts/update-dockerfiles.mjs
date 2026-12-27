#!/usr/bin/env node

import { execSync } from "child_process";
import { readFileSync, writeFileSync } from "fs";

const build = getTurboBuild();

const args = process.argv.slice(2);
for (const filepath of args) {
  updateDockerfile(filepath);
}

function updateDockerfile(dockerfilePath) {
  const instructions = [
    `COPY package.json package.json`,
    `COPY patches patches`,
    `COPY pnpm-lock.yaml pnpm-lock.yaml`,
    `COPY pnpm-workspace.yaml pnpm-workspace.yaml`,
  ];
  for (const { directory } of build.tasks) {
    instructions.push(
      `COPY ${directory}/package.json ${directory}/package.json`
    );
  }
  instructions.sort();

  const dockerfile = readFileSync(dockerfilePath, "utf8");
  writeFileSync(
    dockerfilePath,
    dockerfile.replace(
      /#START pnpm deps.*#END pnpm deps/s,
      `#START pnpm deps\n${instructions.join("\n")}\n#END pnpm deps`
    )
  );
}

function getTurboBuild() {
  try {
    return JSON.parse(
      execSync(`pnpm exec turbo run build --filter='./apps/*' --dry=json`)
    );
  } catch (err) {
    throw new Error(err.toString());
  }
}
