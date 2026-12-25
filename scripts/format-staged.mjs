import { execFileSync } from "node:child_process";

const staged = execFileSync(
  "git",
  ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"],
  { encoding: "utf8" },
)
  .split("\0")
  .filter((file) => /\.(?:[cm]?[jt]sx?|json|jsonc|css|html)$/.test(file));

if (staged.length) {
  execFileSync(
    "node_modules/.bin/oxfmt",
    ["--write", "--no-error-on-unmatched-pattern", ...staged],
    { stdio: "inherit" },
  );
  execFileSync("git", ["add", "--", ...staged], { stdio: "inherit" });
}
