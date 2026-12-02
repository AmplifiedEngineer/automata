import { bootstrap } from "../configuration/schema.ts";
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, readFile, writeFile, rm, access, rename } from "node:fs/promises";
import { command } from "../runtime/process.ts";
import { automataConfigPath } from "../configuration/paths.ts";

const cli = fileURLToPath(new URL("../../cli.ts", import.meta.url));
const modes = [
  ["worker", ["run", "--worker-only"]],
  ["dashboard", ["web"]],
];
const name = (role) => "io.amplifiedengineer.workbench." + role;
const xml = (s) =>
  String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const unit = (s) =>
  '"' +
  String(s)
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("%", "%%")
    .replaceAll("$", "$$") +
  '"';
export function definitions({
  platform,
  exe,
  cwd,
  config,
  envFile,
  home,
  path,
  liamConfig,
  tenant = "default",
}) {
  const entries = Object.entries({ PATH: path, AE_CONFIG: config, LIAM_CONFIG: liamConfig }).filter(
    ([, v]) => v,
  );
  return modes.map(([role, modeArgs]) => {
    const label = name(role) + (tenant === "default" ? "" : "." + tenant),
      args = [exe, "--env-file=" + envFile, cli, ...modeArgs];
    if (platform === "darwin") {
      const log = join(home, "Library", "Logs", "AEWorkbench", label + ".log");
      const body =
        '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>' +
        "<key>Label</key><string>" +
        label +
        "</string><key>ProgramArguments</key><array>" +
        args.map((a) => "<string>" + xml(a) + "</string>").join("") +
        "</array>" +
        "<key>WorkingDirectory</key><string>" +
        xml(cwd) +
        "</string><key>EnvironmentVariables</key><dict>" +
        entries.map(([k, v]) => "<key>" + k + "</key><string>" + xml(v) + "</string>").join("") +
        "</dict>" +
        "<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer>" +
        "<key>ExitTimeOut</key><integer>40</integer><key>StandardOutPath</key><string>" +
        xml(log) +
        "</string><key>StandardErrorPath</key><string>" +
        xml(log) +
        "</string></dict></plist>\n";
      return { label, file: join(home, "Library", "LaunchAgents", label + ".plist"), body };
    }
    const body = [
      "[Unit]",
      "Description=AE Workbench " + role,
      "[Service]",
      "Type=simple",
      "WorkingDirectory=" + cwd.replaceAll("%", "%%"),
      ...entries.map(([k, v]) => "Environment=" + unit(k + "=" + v)),
      "ExecStart=" + args.map(unit).join(" "),
      "Restart=always",
      "RestartSec=10",
      "TimeoutStopSec=40",
      "KillMode=mixed",
      "UMask=0077",
      "[Install]",
      "WantedBy=default.target",
      "",
    ].join("\n");
    return {
      label,
      file: join(
        process.env.XDG_CONFIG_HOME ?? join(home, ".config"),
        "systemd",
        "user",
        label + ".service",
      ),
      body,
    };
  });
}
export async function service(action) {
  if (!["install", "start", "stop", "restart", "status", "uninstall"].includes(action))
    throw Error("Use service install, start, stop, restart, status or uninstall");
  const mac = process.platform === "darwin";
  if (!mac && process.platform !== "linux")
    throw Error("Supported supervisors are launchd and systemd user services");
  const cwd = process.cwd(),
    config = resolve(process.env.AE_CONFIG ?? automataConfigPath()),
    envFile = resolve(process.env.AE_ENV_FILE ?? join(dirname(config), ".env"));
  const { tenant } = bootstrap.parse(JSON.parse(await readFile(config, "utf8")));
  const jobs = definitions({
    tenant,
    platform: process.platform,
    exe: process.execPath,
    cwd,
    config,
    envFile,
    home: homedir(),
    path: process.env.PATH,
    liamConfig: process.env.LIAM_CONFIG,
  });
  const domain = "gui/" + process.getuid();
  const ctl = (args, allow = [0]) =>
    command(mac ? "launchctl" : "systemctl", mac ? args : ["--user", ...args], { allow });
  if (action === "install") {
    await Promise.all([
      access(config),
      access(envFile),
      access(new URL("../../../dist/index.html", import.meta.url)),
    ]);
    if (mac) await mkdir(join(homedir(), "Library", "Logs", "AEWorkbench"), { recursive: true });
    for (const j of jobs) {
      await mkdir(dirname(j.file), { recursive: true });
      await writeFile(j.file + ".tmp", j.body, { mode: 0o600 });
      await rename(j.file + ".tmp", j.file);
    }
    if (!mac) await ctl(["daemon-reload"]);
  }
  for (const j of jobs) {
    if (mac) {
      const id = domain + "/" + j.label;
      const loaded = (await ctl(["print", id], [0, 113])).code === 0;
      if (loaded && ["install", "stop", "restart", "uninstall"].includes(action))
        await ctl(["bootout", id]);
      if (["install", "restart"].includes(action) || (action === "start" && !loaded))
        await ctl(["bootstrap", domain, j.file]);
      if (action === "status") console.log(j.label, loaded ? "loaded" : "stopped");
    } else {
      const service = j.label + ".service";
      if (action === "install") {
        await ctl(["enable", service]);
        await ctl(["restart", service]);
      } else if (action === "uninstall") await ctl(["disable", "--now", service], [0, 1, 5]);
      else if (action === "status") {
        const r = await ctl(["is-active", service], [0, 3, 4]);
        console.log(j.label, r.out);
      } else await ctl([action, service]);
    }
    if (action === "uninstall") await rm(j.file, { force: true });
  }
  if (action === "uninstall" && !mac) await ctl(["daemon-reload"]);
}
