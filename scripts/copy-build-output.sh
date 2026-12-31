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
    mkdir -p build_output/apps/mailer/
    mkdir -p build_output/apps/trpc-server/
    mkdir -p build_output/apps/web/.next/
    mkdir -p build_output/node_modules/@repo/
    mkdir -p build_output/packages/common/prisma/
    mkdir -p build_output/packages/env/
    mkdir -p build_output/pm2/

    print_heading "*" "Copying package.json"

    cp -vR package.json build_output/
    cp -vR apps/mailer/package.json build_output/apps/mailer/
    cp -vR apps/trpc-server/package.json build_output/apps/trpc-server/
    cp -vR apps/web/package.json build_output/apps/web/

    print_heading "*" "Copying dist"

    cp -vR apps/mailer/dist build_output/apps/mailer/
    cp -vR apps/trpc-server/dist build_output/apps/trpc-server/
    cp -vR apps/web/.next build_output/apps/web/
    cp -v packages/env/package.json packages/env/index.ts build_output/packages/env/
    cp -v packages/common/package.json packages/common/ids.ts build_output/packages/common/
    cp -vR packages/common/prisma/client.ts packages/common/prisma/generated build_output/packages/common/prisma/

    print_heading "*" "Copying node_modules"

    # What scripts/start.sh needs: the Prisma CLI, and the client for the seed.
    ./scripts/copy-packages.mjs build_output/node_modules prisma @prisma/client @prisma/adapter-pg
    ln -sfv ../../packages/env build_output/node_modules/@repo/env
    # pm2/ecosystem.config.ts validates the environment with packages/env, which uses Zod.
    cp -RL node_modules/zod build_output/node_modules/
    ln -sfv ../prisma/build/index.js build_output/node_modules/.bin/prisma

    print_heading "*" "Copying other files"

    cp -vR caddy build_output/
    cp -vR data build_output/
    cp -vR pm2/ecosystem.config.js pm2/ecosystem.config.ts pm2/ecosystem.types.ts build_output/pm2/
    cp -vR prisma prisma.config.ts build_output/
    cp -vR scripts build_output/
    cp -vR turbo.json build_output/

    print_heading "=" "$(du -sh build_output | expand)"
}

mkdir -p build_output
copy_build_output >build_output/export-build-output.log 2>&1
