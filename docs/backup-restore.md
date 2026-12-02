# Backup and restore

The local state directory is authoritative for workstream checkpoints, SQLite journals, Git object stores and active worktrees. Preserve it as one unit. The bootstrap configuration, private environment file and a local libSQL registry must be backed up with it. A Turso registry and Liam's separate database need their own provider-side backups.

## Create a consistent local backup

1. Stop both supervised processes and confirm they are stopped:

   ```sh
   bun --no-env-file src/cli.ts service stop
   bun --no-env-file src/cli.ts service status
   ```

2. From the project directory, archive the paths actually configured for `AE_CONFIG`, `AE_ENV_FILE`, `stateDir` and a file-based `registryUrl`. Keep the directory structure and permissions:

   ```sh
   tar -cpf ae-automata-backup.tar -C "$HOME/.config/ae" automata
   tar -tf ae-automata-backup.tar
   ```

   Omit paths that do not apply and substitute custom paths. Do not archive a running SQLite database by copying only its main `.sqlite` file; the WAL may contain committed data.

3. Store the archive encrypted and restrict access. It contains credentials from `.env`, issue history, agent outputs and repository data.

4. Back up Liam's configured storage separately when it is used. For a hosted Turso registry, use the database backup/export process for that database; `configuration.db` will not contain its data.

## Restore

1. Stop the worker and dashboard. Restore onto the same paths where possible because Git worktree metadata records absolute paths.
2. Preserve ownership and file modes while extracting under `$HOME/.config/ae`:

   ```sh
   tar -xpf ae-automata-backup.tar -C "$HOME/.config/ae"
   ```

3. Check the local SQLite files before restarting. For each local database, run:

   ```sh
   bun -e 'import { Database } from "bun:sqlite"; const db = new Database(process.argv[1], { readonly: true }); console.log(db.query("PRAGMA integrity_check").get()); db.close();' ~/.config/ae/automata/harness.sqlite
   bun -e 'import { Database } from "bun:sqlite"; const db = new Database(process.argv[1], { readonly: true }); console.log(db.query("PRAGMA integrity_check").get()); db.close();' ~/.config/ae/automata/configuration.db
   ```

   Each should report `ok`. Skip the registry check when it is hosted.

4. Run `bun --no-env-file src/cli.ts doctor`, then start the services and confirm the dashboard shows the expected tickets, checkpoints and worktrees.

Do not combine a state directory from one backup with a different bootstrap or registry snapshot. Keep a backup from before every schema-changing upgrade until the upgraded installation has run successfully.
