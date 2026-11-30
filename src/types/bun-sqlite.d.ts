// Bun's synchronous SQLite driver mirrors the Node SQLite surface used by this application.
declare module "bun:sqlite" {
  export { DatabaseSync as Database } from "node:sqlite";
}
