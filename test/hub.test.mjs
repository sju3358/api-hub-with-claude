import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import os from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createHub } from "../src/server.mjs";
import { fieldRows } from "../public/common.js";
import { createSpecStore } from "../src/specs.mjs";

const sample = () => JSON.parse(readFileSync(new URL("sample.openapi.json", import.meta.url), "utf8"));
const twoApis = () => {
  const s = sample();
  const other = structuredClone(s.paths["/api/v1/samples/{id}"]);
  other.get.operationId = "API-002";
  other.get.responses[200].content["application/json"].schema = { type: "object", required: [], properties: {} };
  other.get.responses[200].content["application/json"].example = {};
  s.paths["/api/v1/others/{id}"] = other;
  return s;
};
const dir = mkdtempSync(join(os.tmpdir(), "hub-test-"));
const project = join(dir, "project");
let server;
let base;
let port;
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-C", project, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const run = (input, registry = "projects.json") =>
  new Promise((done) => {
    const p = spawn(process.execPath, [fileURLToPath(new URL("../src/publish.mjs", import.meta.url))], { env: { ...process.env, HUB_PROJECTS: join(dir, registry), HUB_DATA: join(dir, "data") } });
    let out = "";
    p.stdout.on("data", (d) => { out += d; });
    p.on("close", (code) => done({ code, ...JSON.parse(out) }));
    p.stdin.end(JSON.stringify(input));
  });
const publish = (extra, registry) => run({ id: "sample", name: "샘플", path: project, stage: "designed", branch: "main", commit: "abc", openapi: sample(), readme: "", ...extra }, registry);
const raw = (host, headers, method = "GET", path = "/api/projects") =>
  new Promise((ok, fail) => {
    const r = request({ host, port, path, method, headers }, (res) => { res.resume(); ok(res.statusCode); });
    r.on("error", fail);
    r.end(method === "POST" ? "{}" : undefined);
  });

before(async () => {
  mkdirSync(join(project, "docs/api"), { recursive: true });
  git("init", "-q", "-b", "main");
  writeFileSync(join(project, "a.txt"), "1");
  git("add", ".");
  git("commit", "-qm", "첫 커밋");
  writeFileSync(join(dir, "projects.json"), JSON.stringify({ projects: [{ id: "sample", name: "샘플", path: project }, { id: "sample", path: project }, { id: "../x", path: project }] }));
  server = createHub({ registryFile: join(dir, "projects.json"), dataDir: join(dir, "data") });
  await new Promise((r) => server.listen(0, "0.0.0.0", r));
  port = server.address().port;
  base = `http://127.0.0.1:${port}`;
});
after(() => {
  server.close();
  server.closeAllConnections();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test("명세가 없는 프로젝트도 목록과 상세가 열리고, 잘못된 등록은 오류로 표시", async () => {
  const list = await (await fetch(`${base}/api/projects`)).json();
  assert.equal(list.projects.length, 1);
  assert.equal(list.errors.length, 2);
  assert.equal(list.projects[0].spec, null);
  assert.equal(list.projects[0].git.branch, "main");
  assert.equal((await fetch(`${base}/projects/sample`)).status, 200);
  assert.equal((await fetch(`${base}/api/projects/none`)).status, 404);
});

test("게시하면 명세와 안내 문서가 표시되고 HTML은 실행되지 않음", async () => {
  const readme = "# 안내\n\n- 버전: v0.1\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1))\n";
  assert.deepEqual(await publish({ readme }), { code: 0, registered: false, changed: [{ id: "API-001", kind: "added" }] });
  const p = await (await fetch(`${base}/api/projects/sample`)).json();
  assert.equal(p.spec.stage, "designed");
  assert.ok(!p.readmeHtml.includes("<script>") && !p.readmeHtml.includes('href="javascript'));
  assert.equal((await (await fetch(`${base}/specs/sample/openapi.json`)).json()).openapi, "3.1.0");
});

test("화면이 불러오는 파일을 모두 제공", async () => {
  const seen = new Set(["/", "/projects/sample"]);
  for (const path of seen) {
    const res = await fetch(`${base}${path}`);
    assert.equal(res.status, 200, path);
    const text = await res.text();
    if (path.startsWith("/swagger/")) continue;
    for (const m of text.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css))"|from "\.(\/[^"]+)"/g)) seen.add(m[1] ?? m[2]);
  }
  assert.ok(seen.has("/common.js"));
});

test("주소: localhost로 열어도 이 PC의 IP로 표시하고 명세의 서버 주소도 바꿈", async () => {
  const file = join(dir, "projects.json");
  const saved = readFileSync(file, "utf8");
  const config = JSON.parse(saved);
  config.projects[0].ports = { http: 8110 };
  writeFileSync(file, JSON.stringify(config));
  const { lanAddress } = await import("../src/system.mjs");
  const ip = (await lanAddress()) ?? "127.0.0.1";
  const p = await (await fetch(`${base}/api/projects/sample`)).json();
  assert.deepEqual(p.links, { spec: `http://${ip}:${port}/specs/sample/openapi.json`, server: `http://${ip}:8110` });
  assert.deepEqual(p.spec.changes.map((c) => [c.id, c.kind]), [["API-001", "added"]]);
  const spec = await (await fetch(`${base}/specs/sample/openapi.json`)).json();
  assert.equal(spec.servers[0].url, `http://${ip}:8110`);
  writeFileSync(file, `${saved} `);
});

test("작성 규칙에 어긋난 명세는 거부하고 기존 게시본 유지", async () => {
  const bad = sample();
  delete bad.paths["/api/v1/samples/{id}"].get.summary;
  const res = await publish({ stage: "implemented", openapi: bad });
  assert.equal(res.code, 1);
  assert.ok(res.detail.length);
  assert.equal((await (await fetch(`${base}/api/projects/sample`)).json()).spec.stage, "designed");
});

test("서버로는 게시할 수 없고 외부 도메인 접속은 거부", async () => {
  assert.equal(await raw("127.0.0.1", { Host: "evil.example" }), 403);
  assert.equal(await raw("127.0.0.1", {}, "POST", "/api/projects/sample/specs"), 404);
});

test("게시: 처음 보는 프로젝트를 자동 등록하고 다른 등록 정보는 유지", async () => {
  writeFileSync(join(dir, "auto.json"), JSON.stringify({ note: "메모", projects: [{ id: "other", path: "C:/other", extra: 1 }] }));
  assert.equal((await publish({ id: "auto" }, "auto.json")).registered, true);
  assert.equal((await publish({ id: "auto" }, "auto.json")).registered, false);
  const saved = JSON.parse(readFileSync(join(dir, "auto.json"), "utf8"));
  assert.equal(saved.note, "메모");
  assert.deepEqual(saved.projects[0], { id: "other", path: "C:/other", extra: 1 });
  assert.equal(saved.projects.length, 2);
});

test("게시: ID나 폴더가 겹치면 거부", async () => {
  const other = await publish({ path: dir });
  assert.ok(other.code === 1 && other.error.includes("다른 폴더"), other.error);
  const renamed = await publish({ id: "renamed" });
  assert.ok(renamed.code === 1 && renamed.error.includes("이미 ID"), renamed.error);
  assert.equal((await publish({ id: "../x" })).code, 1);
});

test("게시: 명세가 거부되면 등록하지 않고, 깨진 등록 파일은 덮어쓰지 않음", async () => {
  assert.equal((await publish({ id: "bad", openapi: {} }, "none.json")).code, 1);
  assert.equal(existsSync(join(dir, "none.json")), false);
  writeFileSync(join(dir, "broken.json"), "{");
  assert.equal((await publish({ id: "broken" }, "broken.json")).code, 1);
  assert.equal(readFileSync(join(dir, "broken.json"), "utf8"), "{");
});

test("게시: 동시에 게시해도 모두 등록", async () => {
  const ids = ["p1", "p2", "p3", "p4"];
  const results = await Promise.all(ids.map((id) => publish({ id, path: join(dir, id) }, "many.json")));
  assert.ok(results.every((r) => r.code === 0), JSON.stringify(results));
  assert.equal(JSON.parse(readFileSync(join(dir, "many.json"), "utf8")).projects.length, 4);
});

test("Git 정보를 읽어도 작업 폴더의 index를 바꾸지 않음", async () => {
  const index = join(project, ".git/index");
  writeFileSync(join(project, "a.txt"), "1");
  const old = statSync(index).mtimeMs;
  const { gitInfo } = await import("../src/git.mjs?fresh");
  assert.equal((await gitInfo(project)).branch, "main");
  assert.equal(statSync(index).mtimeMs, old);
});

test("커밋 안 된 변경은 추적 중인 파일만 셈", async () => {
  const { readGit } = await import("../src/git.mjs");
  writeFileSync(join(project, "cache.tmp"), "x");
  assert.equal((await readGit(project)).dirty, 0);
  writeFileSync(join(project, "a.txt"), "바뀜");
  assert.equal((await readGit(project)).dirty, 1);
  writeFileSync(join(project, "a.txt"), "1");
  rmSync(join(project, "cache.tmp"));
});

test("PC 리소스 표시", async () => {
  const s = await (await fetch(`${base}/api/system`)).json();
  assert.ok(s.cpu >= 0 && s.cpu <= 100 && s.memory.used < s.memory.total && s.disks.length);
});

const T1 = new Date("2026-01-01T00:00:00Z");
const T2 = new Date("2026-02-01T00:00:00Z");
const publishTwice = (name, change, prepare = () => {}) => {
  const store = createSpecStore(join(dir, name));
  const a = twoApis();
  prepare(a);
  assert.equal(store.publish("p", { stage: "designed", openapi: a }, T1).problems, undefined);
  const b = structuredClone(a);
  const result = store.publish("p", { stage: "designed", openapi: change(b) ?? b }, T2);
  assert.equal(result.problems, undefined);
  return { ...result, record: store.get("p") };
};

test("변경일: 바뀐 API만 갱신", () => {
  const { changed, record } = publishTwice("one", (s) => { s.paths["/api/v1/others/{id}"].get.description = "바뀐 설명"; });
  assert.deepEqual(changed, [{ id: "API-002", kind: "changed" }]);
  assert.equal(record.apis["API-001"].changedAt, T1.toISOString());
  assert.equal(record.apis["API-002"].changedAt, T2.toISOString());
  assert.equal(record.apis["API-002"].diff[0].at, "description");
});

test("변경일: 공통 스키마가 바뀌면 그 스키마를 쓰는 API만 갱신", () => {
  const { changed } = publishTwice("schema", (s) => { s.components.schemas.Sample.properties.name.maxLength = 60; });
  assert.deepEqual(changed, [{ id: "API-001", kind: "changed" }]);
});

test("변경일: 키 순서와 required 순서만 바뀌면 그대로", () => {
  const { changed } = publishTwice("order", (s) => {
    s.components.schemas.Sample.required.reverse();
    return Object.fromEntries(Object.entries(s).reverse());
  });
  assert.deepEqual(changed, []);
});

test("변경일: 폐기와 삭제 표시", () => {
  const gone = publishTwice("gone", (s) => {
    delete s.paths["/api/v1/others/{id}"];
    s.paths["/api/v1/samples/{id}"].get["x-api-status"] = "폐기";
  });
  assert.deepEqual(gone.changed, [{ id: "API-001", kind: "removed" }, { id: "API-002", kind: "removed" }]);
  assert.equal(gone.record.removed["API-002"].changedAt, T2.toISOString());
});

test("변경일: 첫 게시는 x-changed-at 날짜를 쓰고, 이후 이 값만 지워도 변경으로 보지 않음", () => {
  const { changed, record } = publishTwice(
    "first",
    (s) => { delete s.paths["/api/v1/samples/{id}"].get["x-changed-at"]; },
    (s) => { s.paths["/api/v1/samples/{id}"].get["x-changed-at"] = "2025-12-01"; },
  );
  assert.deepEqual(changed, []);
  assert.equal(record.apis["API-001"].changedAt, "2025-12-01");
});

const addEvents = (s) => {
  const event = { direction: "server-to-client", "x-api-status": "신규", summary: "샘플 변경", description: "샘플이 바뀔 때 보낸다.", schema: { $ref: "#/components/schemas/Sample" }, example: { id: 1, name: "샘플", memo: null, createdAt: "2026-01-01T09:00:00+09:00" } };
  s["x-socket-io"] = { clientVersion: "4.x", description: "연결 방법", events: [{ ...event, id: "EVT-001", name: "sample:changed" }, { ...event, id: "EVT-002", name: "sample:count", schema: { type: "integer" }, example: 1 }] };
};

test("변경일: Socket.IO 이벤트도 추가·변경·삭제를 기록", () => {
  assert.deepEqual(publishTwice("io-add", addEvents).changed, [{ id: "EVT-001", kind: "added" }, { id: "EVT-002", kind: "added" }]);
  const edit = publishTwice("io-edit", (s) => { s.components.schemas.Sample.properties.name.maxLength = 60; }, addEvents);
  assert.deepEqual(edit.changed, [{ id: "API-001", kind: "changed" }, { id: "EVT-001", kind: "changed" }]);
  assert.equal(edit.record.apis["EVT-002"].changedAt, T1.toISOString());
  assert.deepEqual(publishTwice("io-conn", (s) => { s["x-socket-io"].clientVersion = "5.x"; }, addEvents).changed.map((c) => c.id), ["EVT-001", "EVT-002"]);
  const gone = publishTwice("io-gone", (s) => { s["x-socket-io"].events.pop(); }, addEvents);
  assert.deepEqual(gone.changed, [{ id: "EVT-002", kind: "removed" }]);
  assert.equal(gone.record.removed["EVT-002"].path, "sample:count");
});

test("Socket.IO 데이터 구조를 필드 목록으로 표시", () => {
  const s = sample();
  s.components.schemas.Sample.properties.children = { type: "array", description: "하위", items: { $ref: "#/components/schemas/Sample" } };
  const rows = fieldRows(s, { type: "object", required: ["item"], properties: { item: { $ref: "#/components/schemas/Sample" } } });
  assert.deepEqual(rows.map((r) => r.name), ["item", "item.id", "item.name", "item.memo", "item.createdAt", "item.children"]);
  assert.deepEqual([rows[0].required, rows[3].type, rows[5].required, rows[5].type], [true, "string | null", false, "object[]"]);
  assert.deepEqual(fieldRows(s, { type: "integer" }).map((r) => [r.name, r.type]), [["(값)", "integer"]]);
  assert.ok(fieldRows(s, { oneOf: [{ $ref: "#/components/schemas/Sample" }, { type: "null" }] }).some((r) => r.name === "id"));
});

test("자기 자신을 참조하는 스키마도 비교 가능", () => {
  const { changed } = publishTwice("tree", (s) => { s.info.title = "제목 변경"; }, (s) => {
    s.components.schemas.Sample.properties.children = { type: "array", description: "하위", items: { $ref: "#/components/schemas/Sample" } };
  });
  assert.deepEqual(changed, []);
});
