import type { CommandJournal, OperatorCommand } from "#/src/domain/direction.ts";
export function controlWorkstream(journal: CommandJournal, key: string, input: OperatorCommand) {
  return journal.recordOperatorCommand(key, input);
}
