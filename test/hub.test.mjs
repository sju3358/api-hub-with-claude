import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import os from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createHub } from "../src/server.mjs";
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
const post = (path, body, headers = {}) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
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
  const res = await post("/api/projects/sample/specs", { stage: "designed", branch: "main", commit: "abc", openapi: sample(), readme });
  assert.deepEqual(await res.json(), { changed: [{ id: "API-001", kind: "added" }] });
  const p = await (await fetch(`${base}/api/projects/sample`)).json();
  assert.equal(p.spec.stage, "designed");
  assert.ok(!p.readmeHtml.includes("<script>") && !p.readmeHtml.includes('href="javascript'));
  assert.equal((await (await fetch(`${base}/specs/sample/openapi.json`)).json()).openapi, "3.1.0");
});

test("작성 규칙에 어긋난 명세는 거부하고 기존 게시본 유지", async () => {
  const bad = sample();
  delete bad.paths["/api/v1/samples/{id}"].get.summary;
  const res = await post("/api/projects/sample/specs", { stage: "implemented", openapi: bad, readme: "" });
  assert.equal(res.status, 400);
  assert.ok((await res.json()).detail.length);
  assert.equal((await (await fetch(`${base}/api/projects/sample`)).json()).spec.stage, "designed");
});

test("다른 PC, 브라우저, 외부 도메인, 등록되지 않은 프로젝트의 게시 거부", async (t) => {
  assert.equal((await post("/api/projects/none/specs", {})).status, 404);
  assert.equal((await post("/api/projects/sample/specs", {}, { Origin: "http://evil.example" })).status, 403);
  assert.equal(await raw("127.0.0.1", { Host: "evil.example" }), 403);
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i.family === "IPv4" && !i.internal && !i.address.startsWith("169.254."))?.address;
  if (!lan) return t.diagnostic("외부 네트워크 주소가 없어 다른 PC 조건은 확인하지 못함");
  assert.equal(await raw(lan, {}), 200);
  assert.equal(await raw(lan, {}, "POST", "/api/projects/sample/specs"), 403);
});

test("Git 정보를 읽어도 작업 폴더의 index를 바꾸지 않음", async () => {
  const index = join(project, ".git/index");
  writeFileSync(join(project, "a.txt"), "1");
  const old = statSync(index).mtimeMs;
  const { gitInfo } = await import("../src/git.mjs?fresh");
  assert.equal((await gitInfo(project)).branch, "main");
  assert.equal(statSync(index).mtimeMs, old);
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

test("자기 자신을 참조하는 스키마도 비교 가능", () => {
  const { changed } = publishTwice("tree", (s) => { s.info.title = "제목 변경"; }, (s) => {
    s.components.schemas.Sample.properties.children = { type: "array", description: "하위", items: { $ref: "#/components/schemas/Sample" } };
  });
  assert.deepEqual(changed, []);
});
