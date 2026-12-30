import { test } from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { maskSecrets } from "../src/domain/mask-secrets.ts";
import { storedOutput } from "../src/domain/agent-event.ts";
import { timedPhase } from "../src/domain/timed-phase.ts";

// Split so that no secret scanner mistakes these samples for real credentials.
const join = (...parts) => parts.join("");
const SECRETS = {
  github: join("gh", "p_", "a1B2".repeat(9)),
  "github fine-grained": join("github", "_pat_", "a1B2_".repeat(9)),
  openai: join("sk", "-proj-", "a1B2".repeat(9)),
  anthropic: join("sk", "-ant-oat01-", "a1B2".repeat(9)),
  aws: join("AK", "IA", "ABCD1234EFGH5678"),
  slack: join("xo", "xb-", "1234567890-abcdef"),
  atlassian: join("ATA", "TT3x", "a1B2".repeat(9)),
  jwt: join("ey", "J", "hbGciOiJI", ".", "eyJzdWIiOiIx", ".", "c2lnbmF0dXJl"),
};

for (const [name, secret] of Object.entries(SECRETS))
  test(`masks a ${name} token and keeps the text around it`, () => {
    const masked = maskSecrets(`before ${secret} after`);
    assert.equal(masked, "before [secret removed] after");
  });

test("masks authorization values, URL passwords and named values", () => {
  const cases = [
    ["Authorization: Bearer abcdefgh12345678", "abcdefgh12345678"],
    ["postgres://admin:hunter2hunter2@db:5432/app", "hunter2hunter2"],
    ["DATABASE_PASSWORD=correct-horse", "correct-horse"],
    ['"clientSecret": "s3cr3t-value"', "s3cr3t-value"],
    ["export API_KEY='two words'", "two words"],
  ];
  for (const [text, secret] of cases) {
    const masked = maskSecrets(text);
    assert.ok(!masked.includes(secret), masked);
    assert.ok(masked.includes("[secret removed]"), masked);
  }
});

test("masks a private key, also when the output stops before its end", () => {
  const begin = join("-----BEGIN RSA ", "PRIVATE KEY-----");
  const end = join("-----END RSA ", "PRIVATE KEY-----");
  assert.equal(maskSecrets(`a\n${begin}\nMIIabc\n${end}\nb`), "a\n[secret removed]\nb");
  assert.equal(maskSecrets(`a\n${begin}\nMIIabc`), "a\n[secret removed]");
});

test("leaves ordinary output unchanged", () => {
  const text = [
    "14 passed, 0 failed in 2.1s",
    "const tokens = 1024;",
    "src/auth/token-store.ts:12: keyboard: true",
    "https://example.com/a/b?c=d",
    "KEY=${VALUE} MAX_TOKENS=4000",
    "commit 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b",
  ].join("\n");
  assert.equal(maskSecrets(text), text);
});

test("a secret that crosses the cut leaves no part behind", () => {
  const secret = SECRETS.github;
  const text = "x ".repeat(100) + secret + " " + "y".repeat(3980);
  const stored = storedOutput(maskSecrets(text), "short");
  assert.equal(stored.length, 4000);
  assert.ok(!stored.includes(secret.slice(-6)));
});

test("masking time grows in line with the input", () => {
  const nearMatches = ["ghp_a ", "a".repeat(64), "TOKEN", "eyJaaaaaaaaa.", "://a:b", "-----BEGIN "];
  const time = (text) =>
    Math.min(
      ...Array.from({ length: 5 }, () => {
        const started = performance.now();
        maskSecrets(text);
        return performance.now() - started;
      }),
    );
  for (const piece of nearMatches) {
    const small = piece.repeat(Math.ceil(100_000 / piece.length));
    const base = Math.max(1, time(small));
    const large = time(piece.repeat(Math.ceil(1_000_000 / piece.length)));
    // Ten times the input: quadratic work would take a hundred times as long.
    assert.ok(large < base * 50, `${JSON.stringify(piece.slice(0, 12))}: ${base} ms, ${large} ms`);
  }
});

const job = (over = {}) => ({ key: "DEMO-1", seen: {}, pr: null, op: null, ...over });
const op = (phase, attempt = 0) => ({ op: { phase, attempt } });
const PHASES = [
  ["queued", job()],
  ["plan", job(op("plan"))],
  ["approval", job(op("approval"))],
  ["approval", job({ waiting: { question: "Which one?" } })],
  ["waiting", job({ ...op("build"), waitingOn: ["DEMO-2"] })],
  ["build", job(op("build"))],
  ["repair", job(op("build", 1))],
  ["checks", job(op("checks", 1))],
  ["review", job(op("review"))],
  ["publish", job(op("publish"))],
  ["publish", job(op("receipt"))],
  ["pr", job({ pr: 7 })],
  ["closed", job({ pr: 7, terminal: "merged", ...op("build") })],
];
for (const [phase, state] of PHASES)
  test(`${JSON.stringify(state).slice(27, 90)} is timed as ${phase}`, () => {
    assert.equal(timedPhase(state), phase);
  });
