# Serving native apps with OpenAPI

The API's procedures could also be served as a REST API with an OpenAPI description, from which
Swift and Kotlin clients can be generated. None of this is built yet.

## How

oRPC 1.x has it in two packages, `@orpc/openapi` and `@orpc/zod`:

- `OpenAPIHandler` (from `@orpc/openapi/node`) serves a router over HTTP. It takes the same
  `appRouter` as the WebSocket handler, so the procedures, their input checks and
  `authorizedProcedure` are shared.
- A native app would keep its entries on the device and use the `sync` procedures (`pull`, `push`,
  `changes` and `changePassword`). `changes` sends events, so over HTTP it needs a streamed response.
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
  from. `sync.push` and `sync.changePassword` already do.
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
