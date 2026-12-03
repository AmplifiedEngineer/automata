import { homedir } from "node:os";
import { join } from "node:path";

export function automataConfigDir() {
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "ae", "automata");
}

export function expandHomePath(path: string, home = process.env.HOME || homedir()) {
  return path.replace(/^~(?=$|[\\/])/, home).replace(/\$\{HOME\}|\$HOME/g, home);
}

export function automataConfigPath() {
  return join(automataConfigDir(), "config.json");
}

export function codexHomeDir() {
  return join(automataConfigDir(), "codex");
}
