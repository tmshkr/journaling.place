# journaling.place

Journaling Place is an end-to-end encrypted journaling app.

You can use it at https://journaling.place or self-host.

## Getting Started

See [.env.example](.env.example) for the necessary environment variables.

### Local MongoDB (macOS)

🔁 Prisma needs MongoDB to run as a replica set, because it uses transactions. A
single-node replica set is enough:

1. Install MongoDB and the shell:

   ```bash
   brew tap mongodb/brew
   brew trust --formula mongodb/brew/mongodb-community
   brew trust --formula mongodb/brew/mongodb-database-tools  # a dependency
   brew install mongodb/brew/mongodb-community mongosh
   ```

2. Add a replica set name to `$(brew --prefix)/etc/mongod.conf`:

   ```yaml
   replication:
     replSetName: rs0
   ```

3. Start it, then initiate the replica set once:

   ```bash
   brew services start mongodb-community
   mongosh --eval 'rs.initiate({ _id: "rs0", members: [{ _id: 0, host: "localhost:27017" }] })'
   ```

4. Install [pnpm](https://pnpm.io/installation), then run `pnpm install`.

5. Set `MONGO_URI=mongodb://localhost/jp-dev` in `.env`, then run `pnpm run dev`.

Check it with `mongosh --eval 'rs.status().members[0].stateStr'`, which should print `PRIMARY`.
