import { test } from "./support/bun-test.mjs";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Liam, repoScope } from "../src/adapters/memory/liam.ts";
import { Store } from "../src/adapters/journal/sqlite-journal.ts";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "liam-test-"));
  const bin = join(dir, "liamd"),
    log = join(dir, "rpc.jsonl");
  const schema = (keys) => ({
    type: "object",
    properties: Object.fromEntries(keys.map((k) => [k, {}])),
  });
  const descriptors = [
    {
      name: "remember",
      inputSchema: schema(["kind", "label", "content", "scope", "subject"]),
    },
    {
      name: "recall",
      inputSchema: schema(["scope", "query", "k"]),
    },
  ];
  await writeFile(
    bin,
    `#!/usr/bin/env node
const fs=require('node:fs'),lines=require('node:readline').createInterface({input:process.stdin});
if(process.argv[2]!=='proxy')process.exit(3);
let initialised=false;
lines.on('line',line=>{
  const m=JSON.parse(line);fs.appendFileSync(${JSON.stringify(log)},line+'\\n');
  const send=result=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n');
  if(m.method==='initialize')return send({protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'test',version:'1'}});
  if(m.method==='notifications/initialized'){initialised=true;return;}
  if(!initialised)process.exit(4);
  if(m.method==='tools/list')return send({tools:${JSON.stringify(descriptors)}});
  const a=m.params.arguments;
  if(m.params.name==='remember'){
    if(fs.existsSync(${JSON.stringify(join(dir, "reject"))}))return send({isError:true,content:[{type:'text',text:'store unavailable'}]});
    return send({content:[{type:'text',text:'recorded'}]});
  }
  setTimeout(()=>send({content:[{type:'text',text:a.scope+' '+a.query}],structuredContent:{degraded:['embed_failed']}}),a.query==='slow'?25:0);
});
`,
    {
      mode: 0o700,
    },
  );
  const c = {
      stateDir: dir,
      liamBinary: bin,
    },
    db = new Store(dir),
    memory = new Liam(c);
  t.after(async () => {
    memory.close();
    db.close();
    await rm(dir, {
      recursive: true,
      force: true,
    });
  });
  return {
    dir,
    db,
    memory,
    log: async () => (await readFile(log, "utf8")).trim().split("\n").map(JSON.parse),
  };
}
test("Liam negotiates MCP once and correlates overlapping scoped recalls", async (t) => {
  const { memory, log } = await fixture(t);
  const [a, b] = await Promise.all([
    memory.recall("ORG/one.repo", "slow"),
    memory.recall("org/one_2erepo", "fast"),
  ]);
  assert.equal(a.text, "ae/org/one_2erepo slow");
  assert.equal(b.text, "ae/org/one_5f2erepo fast");
  assert.deepEqual(a.degraded, ["embed_failed"]);
  assert.equal((await log()).filter((m) => m.method === "initialize").length, 1);
});
test("old journal entries backfill and a failed remember retries with the same subject", async (t) => {
  const { dir, db, memory, log } = await fixture(t);
  db.save(
    {
      key: "DEMO-4",
      repo: "org/repo",
    },
    "lesson",
    {
      observation: "Check empty input.",
    },
  );
  db.save(
    {
      key: "DEMO-4",
      repo: "org/repo",
    },
    "checkout",
    {
      head: "internal",
    },
  );
  await writeFile(join(dir, "reject"), "yes");
  await assert.rejects(memory.sync(db), /store unavailable/);
  await rm(join(dir, "reject"));
  await Promise.all([memory.sync(db), memory.sync(db)]);
  await memory.sync(db);
  const writes = (await log())
    .filter((m) => m.params?.name === "remember")
    .map((m) => m.params.arguments);
  assert.equal(writes.length, 2);
  assert.equal(writes[0].subject, writes[1].subject);
  assert.equal(writes[1].scope, repoScope("org/repo"));
  assert.match(writes[1].content, /DEMO-4.*journal event 1/s);
  assert.match(writes[1].content, /Check empty input/);
  assert.equal(db.unexported(db.memoryWatermark()).length, 0);
});
