import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { after, test } from "node:test";
import { createLog } from "../src/logs.mjs";
import { createRegistry } from "../src/registry.mjs";

const dir = mkdtempSync(join(os.tmpdir(), "hub-units-"));
const project = dir;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
after(() => rmSync(dir, { recursive: true, force: true }));

test("로그: 500줄 제한, 비밀값, 한글 인코딩", async () => {
  const log = createLog({ DB_PASSWORD: "s3cr3t-value" });
  for (let i = 0; i < 600; i += 1) log.add(`줄 ${i}`);
  assert.equal(log.lines.length, 500);
  const s = new PassThrough();
  log.attach(s);
  s.write("Authorization: Bearer abcdefghijk\npostgres://user:pw1234@host/db\nx s3cr3t-value y\n");
  s.end(Buffer.from([0xc7, 0xd1, 0xb1, 0xdb, 0x0a]));
  await sleep(50);
  const text = log.lines.join("\n");
  assert.ok(!/abcdefghijk|pw1234|s3cr3t/.test(text), text.slice(-300));
  assert.equal(log.lines.at(-1), "한글");
});

test("등록 정보 검사", () => {
  const file = join(dir, "check.json");
  const errorsOf = (p) => {
    writeFileSync(file, JSON.stringify({ projects: [{ id: "x", path: project, modes: ["mock"], run: ["a"], ports: { http: 18000 }, ...p }] }));
    return createRegistry(file, 8000)().projects.get("x").server.errors;
  };
  assert.deepEqual(errorsOf({}), []);
  assert.deepEqual(errorsOf({ run: undefined, type: "spring-gradle" }), []);
  for (const bad of [{ ports: { http: 8000 } }, { ports: { http: 8905 } }, { ports: {} }, { ports: { http: 80 } }, { run: 1 }, { mockEnv: { A: 1 } }, { run: undefined }, { modes: ["prod"] }, { env: { A: 1 } }, { readyCheck: "//evil" }, { ports: { http: 18000, socket: { port: 18010, env: "S" } } }]) {
    assert.ok(errorsOf(bad).length, JSON.stringify(bad));
  }
});
