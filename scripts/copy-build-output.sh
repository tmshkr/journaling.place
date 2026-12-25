#!/bin/bash -e

print_heading() {
    echo
    printf "%0.s$1" $(seq 1 ${#2})
    echo
    echo "$2"
    printf "%0.s$1" $(seq 1 ${#2})
    echo
    echo
}

copy_build_output() {
    print_heading "=" "Copying build output to $(pwd)/build_output"

    mkdir -p build_output/node_modules/.bin
    mkdir -p build_output/apps/prompt-of-the-day/
    mkdir -p build_output/apps/trpc-server/
    mkdir -p build_output/apps/web/.next/
    mkdir -p build_output/packages/env/
    mkdir -p build_output/packages/mailer/
    mkdir -p build_output/pm2/

    print_heading "*" "Copying package.json"

    cp -vR package.json build_output/
    cp -vR apps/prompt-of-the-day/package.json build_output/apps/prompt-of-the-day/
    cp -vR apps/trpc-server/package.json build_output/apps/trpc-server/
    cp -vR apps/web/package.json build_output/apps/web/

    print_heading "*" "Copying dist"

    cp -vR apps/prompt-of-the-day/dist build_output/apps/prompt-of-the-day/
    cp -vR apps/trpc-server/dist build_output/apps/trpc-server/
    cp -vR apps/web/.next build_output/apps/web/
    cp -vR packages/mailer build_output/packages/
    cp -v packages/env/package.json packages/env/index.ts build_output/packages/env/

    print_heading "*" "Copying node_modules"

    # What scripts/start.sh needs: the Prisma CLI and client. pnpm keeps each
    # package next to its own dependencies in node_modules/.pnpm, linked with
    # symlinks, so copy those directories into one flat node_modules.
    cp -RL "$(dirname "$(realpath node_modules/prisma)")"/. build_output/node_modules/
    cp -RL "$(dirname "$(dirname "$(realpath node_modules/@prisma/client)")")"/. build_output/node_modules/
    # pm2/ecosystem.config.ts validates the environment with packages/env, which uses Zod.
    cp -RL node_modules/zod build_output/node_modules/
    ln -sfv ../prisma/build/index.js build_output/node_modules/.bin/prisma

    print_heading "*" "Copying other files"

    cp -vR caddy build_output/
    cp -vR data build_output/
    cp -vR pm2/ecosystem.config.js pm2/ecosystem.config.ts pm2/ecosystem.types.ts build_output/pm2/
    cp -vR prisma build_output/
    cp -vR scripts build_output/
    cp -vR turbo.json build_output/

    print_heading "=" "$(du -sh build_output | expand)"
}

mkdir -p build_output
copy_build_output >build_output/export-build-output.log 2>&1
