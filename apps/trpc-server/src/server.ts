import { createServer } from "./createServer.ts";

const port = 3333;

createServer().listen(port, () => {
  console.log(`✅ WebSocket Server listening on ws://localhost:${port}`);
});
