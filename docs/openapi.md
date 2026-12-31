# Serving native apps with OpenAPI

The API's procedures could also be served as a REST API with an OpenAPI description, from which
Swift and Kotlin clients can be generated. None of this is built yet.

## How

oRPC 1.x has it in two packages, `@orpc/openapi` and `@orpc/zod`:

- `OpenAPIHandler` (from `@orpc/openapi/node`) serves a router over HTTP. It takes the same
  `appRouter` as the WebSocket handler, so the procedures, their input checks and
  `authorizedProcedure` are shared.
- A native app would keep its entries on the device and use the `sync` procedures: `pull`, `push`,
  `changes`, `changePassword`, and `getKeyCheck` and `addKeyCheck` for checking a password (below).
  `changes` sends events, so over HTTP it needs a streamed response. From the others it only needs
  `journal.getTestJournals`, `user.setSalt` and `user.updateNotifications`: the rest of `journal` and
  `user` is for old web clients ([old-clients.md](old-clients.md)).
- `.route({ method, path })` gives a procedure its HTTP method and path. The WebSocket client ignores
  it.
- `OpenAPIGenerator`, with `ZodToJsonSchemaConverter`, writes the OpenAPI document from the Zod
  schemas. Each procedure also needs an `.output()` schema, or its reply isn't described.
- Swift OpenAPI Generator and OpenAPI Generator (for Kotlin) turn that document into clients.

It can listen on the HTTP server in `createServer.ts`, with a route such as `/api/v1` in the Caddyfile.

## What to settle first

- **Sign-in.** `getSession` reads a browser's cookie. A native app needs a token instead, and magic
  links that open the app.
- **The salt check.** The server compares the user's salt with the one from when the client connected.
  HTTP requests have no connection to remember it, so each write has to send the salt its key was made
  from. `sync.push`, `sync.changePassword` and `sync.addKeyCheck` already do.
- **Bytes.** The `sync` procedures send `ciphertext`, `iv` and `salt` as base64 strings
  (`format: byte`), which generated clients understand. `journal` and `user` send arrays of numbers,
  which are larger.

## Encryption

The server can't help a client with this, so a native app has to match
`apps/web/src/services/crypto.ts` exactly:

- Key: PBKDF2 with SHA-256, 100,000 iterations and the user's 16-byte salt, for AES-GCM with 256 bits
- A new random 12-byte IV for every save
- AES-GCM's 16-byte tag is at the end of the ciphertext
- The text is a Quill Delta as JSON, in UTF-8. The web app also accepts plain text

### Checking a password

The account has a key check: `KEY_CHECK_TEXT` (`packages/common/sync/schemas.ts`), encrypted like an
entry with the user's key. A client has to send one with each new salt: `user.setSalt` takes it as
`keyCheck`, which only older web clients leave out, and `sync.changePassword` requires it, made with the
new key.

To judge a password, derive its key with the user's salt and call `sync.getKeyCheck`. It returns the
current salt, and the check for it or null. If the salt isn't the one the key was made from, start again
with that one. Then:

1. If the key decrypts the check, the password is right.
2. Otherwise, it's still right if the key decrypts one of the entries that `journal.getTestJournals`
   returns, or one on the device with this salt. An account from before there were checks can have
   entries with a second, mistyped password.
3. If there are such entries and it decrypts none, or there are none but there is a check, it's wrong.
4. If there is neither a check nor an entry, nothing can tell. Ask for the password a second time, and
   go through these steps again. If it's still so, call `sync.addKeyCheck` with the salt and the new
   check before storing the key. It returns the check that the account has now, which can be another
   device's: the password is right only if its key decrypts that one.

If a call fails, nothing is decided. That isn't a wrong password.
