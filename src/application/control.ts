import type { CommandJournal, OperatorCommand } from "../domain/direction.ts";
export function controlWorkstream(journal: CommandJournal, key: string, input: OperatorCommand) {
  return journal.recordCommand(key, input);
}
