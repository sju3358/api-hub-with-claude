// 샘플 백엔드를 실제로 켜고 끄는 테스트. Windows에서만 동작
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import os from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { closeHelper, killTree } from "../src/procs.mjs";
import { createHub } from "../src/server.mjs";

const dir = mkdtempSync(join(os.tmpdir(), "hub-servers-"));
const project = join(dir, "sample project");
const configFile = join(dir, "projects.json");
const node = process.execPath;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-C", project, ...args], { stdio: "ignore" });
const entry = (id, port, extra = {}) => ({ id, name: id, path: project, modes: ["mock", "api"], run: [node, "server.mjs"], ports: { http: port, socket: { port: port + 1, env: "SOCKET_PORT" } }, readyCheck: "/api/v1/samples/1", ...extra });

const projects = [
  entry("main", 18010, { env: { SAMPLE_URL: "http://127.0.0.1:1" }, build: [node, "-e", "setTimeout(() => console.log('built'), 300)"] }),
  entry("temp", 18020),
  entry("fixed", 18030, { ports: { http: 18030, plc: 18035 } }),
  entry("badbuild", 18040, { build: [node, "-e", "console.error('컴파일 오류'); process.exit(1)"] }),
  entry("badstart", 18050, { env: { FAIL_START: "1" } }),
  entry("liar", 18060, { env: { LIE: "1" } }),
  entry("notmock", 18070, { run: [node, "-e", "require('http').createServer((q,s)=>s.end()).listen(process.env.SERVER_PORT)"], readyCheck: undefined }),
  entry("badbat", 18045, { build: ["fail.bat"] }),
  entry("slow", 18080, { build: [node, "-e", "setTimeout(() => {}, 60000)"] }),
  entry("dup1", 18090),
  entry("dup2", 18090),
  { id: "plain", path: project },
  entry("mockonly", 18100, { modes: ["mock"] }),
  entry("batch", 18110, { build: ["build it.bat", "a b"] }),
  ...[1, 2, 3, 4, 5].map((n) => entry(`m${n}`, 18200 + n * 10)),
];
let server;
let base;
let port;

const json = async (path, options) => {
  const res = await fetch(base + path, options);
  return { status: res.status, headers: res.headers, body: await res.json() };
};
const post = (id, action, body = {}, headers = {}) => json(`/api/projects/${id}/${action}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
const view = async (id) => (await json(`/api/projects/${id}`)).body.server;
const waitFor = async (id, ...states) => {
  for (let i = 0; i < 150; i += 1) {
    const v = await view(id);
    if (states.includes(v.state)) return v;
    await sleep(100);
  }
  assert.fail(`${id}: ${states} 상태가 되지 않음: ${JSON.stringify(await view(id))}`);
};
const on = async (id, mode = "mock", extra = {}) => {
  const r = await post(id, "start", { mode, ...extra });
  assert.equal(r.status, 200, r.body.message);
  return waitFor(id, "running", "failed", "conflict");
};
const isOpen = (p) => new Promise((done) => {
  const s = connect(p, "127.0.0.1", () => { s.destroy(); done(true); });
  s.on("error", () => done(false));
});
const occupy = (p) => new Promise((done) => {
  const child = spawn(node, ["-e", `require('net').createServer().listen(${p}, '0.0.0.0', () => console.log('ok'))`], { stdio: ["ignore", "pipe", "ignore"] });
  child.stdout.once("data", () => done(child));
});

before(async () => {
  cpSync(fileURLToPath(new URL("sample-backend", import.meta.url)), project, { recursive: true });
  writeFileSync(join(project, "build it.bat"), '@echo off\r\nif not "%~1"=="a b" exit /b 5\r\necho batch-ok\r\n');
  // Gradle 래퍼와 같은 방식으로 끝나는 실패
  writeFileSync(join(project, "fail.bat"), '@echo off\r\ngoto end\r\n:end\r\n"%COMSPEC%" /c exit 7\r\n');
  writeFileSync(join(project, "run.bat"), `@echo off\r\n"${node}" server.mjs\r\n`);
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "init");
  writeFileSync(configFile, JSON.stringify({ projects }));
  process.env.HUB_TEST_LEAK = "leak";
  server = createHub({ registryFile: configFile, dataDir: join(dir, "data"), maxActive: 4 });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  port = server.address().port;
  base = `http://127.0.0.1:${port}`;
});
after(async () => {
  await server.servers.stopAll();
  server.close();
  server.closeAllConnections();
  closeHelper();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test("켜기, 테스트 호출, 모드 바꾸기, 끄기", async (t) => {
  await t.test("동시에 켜도 한 번만 실행(AC-08)", async () => {
    const all = await Promise.all([1, 2, 3].map(() => post("main", "start", { mode: "mock" })));
    assert.ok(all.every((r) => r.status === 200));
    const v = await waitFor("main", "running");
    assert.equal(v.mode, "mock");
    assert.deepEqual(v.ports, { http: 18010, socket: 18011 });
    const { lines } = (await json("/api/projects/main/logs")).body;
    assert.equal(lines.filter((l) => l === "built").length, 1);
    assert.equal(lines.filter((l) => l.includes("샘플 서버 시작")).length, 1);
  });
  await t.test("허브를 거친 API 호출(AC-11)", async () => {
    const ok = await json("/proxy/main/api/v1/samples/7");
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.name, "Mock 샘플");
    assert.ok(ok.headers.get("content-security-policy").includes("sandbox"));
    const echo = await json("/proxy/main/echo", { method: "POST", body: "본문", headers: { Origin: base } });
    assert.deepEqual(echo.body, { method: "POST", body: "본문", origin: null });
    const moved = await fetch(`${base}/proxy/main/moved`, { redirect: "manual" });
    assert.equal(moved.headers.get("location"), "/proxy/main/env");
  });
  await t.test("에러 지정(AC-21)", async () => {
    assert.equal((await json("/proxy/main/api/v1/samples/7", { headers: { "X-Mock-Status": "404" } })).status, 404);
  });
  await t.test("SSE가 끊기지 않고 전달됨(AC-23)", async () => {
    const res = await fetch(`${base}/proxy/main/events`);
    const reader = res.body.getReader();
    assert.ok(Buffer.from((await reader.read()).value).toString().includes("tick"));
    assert.ok(Buffer.from((await reader.read()).value).toString().includes("tick"));
    await reader.cancel();
  });
  await t.test("다른 사이트에서 온 요청 거부", async () => {
    assert.equal((await post("main", "stop", {}, { Origin: "http://evil.example" })).status, 403);
    assert.equal((await json("/proxy/main/env", { headers: { Origin: "http://evil.example" } })).status, 403);
    assert.equal((await json("/api/projects/main/stop", { method: "POST", body: "{}" })).status, 415);
    assert.equal((await view("main")).state, "running");
  });
  await t.test("서버별 CPU와 메모리(AC-13)", async () => {
    assert.ok((await view("main")).usage.memory > 1024 * 1024);
    await sleep(3100);
    assert.notEqual((await view("main")).usage.cpu, null);
  });
  await t.test("브랜치를 바꾸면 재시작 필요(AC-02)", async () => {
    git("switch", "-qc", "other");
    await sleep(5100);
    const v = await view("main");
    assert.equal(v.git.branch, "main");
    assert.equal(v.restartNeeded, true);
  });
  await t.test("켜진 상태에서 다른 모드는 거부", async () => {
    assert.equal((await post("main", "start", { mode: "api" })).status, 409);
  });
  await t.test("끄면 포트가 해제되고 호출을 막음(AC-06, 12)", async () => {
    assert.equal((await post("main", "stop")).body.state, "stopped");
    assert.equal(await isOpen(18010), false);
    assert.equal(await isOpen(18011), false);
    const r = await json("/proxy/main/api/v1/samples/7");
    assert.equal(r.status, 409);
    assert.ok(r.body.message.includes("서버를 켜세요"));
  });
  await t.test("API 모드는 같은 주소, 정한 환경 변수만 전달(AC-22)", async () => {
    const v = await on("main", "api");
    assert.equal(v.ports.http, 18010);
    const env = (await json("/proxy/main/env")).body;
    assert.equal(env.mock, false);
    assert.equal(env.url, "http://127.0.0.1:1");
    assert.ok(!env.names.includes("HUB_TEST_LEAK"));
  });
  await t.test("재시작", async () => {
    assert.equal((await post("main", "restart")).status, 200);
    const v = await waitFor("main", "running", "failed");
    assert.equal(v.state, "running");
    assert.equal(v.mode, "api");
    assert.equal(v.git.branch, "other");
    await post("main", "stop");
  });
});

test("포트 충돌: 원인을 보여주고, 임시 포트로 실행하며, 상대를 종료하지 않음(AC-09, 15, 16)", async () => {
  const other = await occupy(18020);
  try {
    const v = await on("temp");
    assert.equal(v.state, "conflict");
    assert.equal(v.conflicts[0].port, 18020);
    assert.equal(v.conflicts[0].pid, other.pid);
    assert.equal(v.conflicts[0].process, "node.exe");
    assert.equal(v.canUseTemporary, true);
    const t = await on("temp", "mock", { temporary: true });
    assert.equal(t.state, "running", t.error);
    assert.equal(t.temporary, true);
    assert.ok(t.ports.http >= 8900 && t.ports.socket === t.ports.http + 1);
    assert.equal((await json("/proxy/temp/api/v1/samples/1")).status, 200);
    await post("temp", "stop");
    assert.equal(await isOpen(18020), true);
    assert.equal(other.exitCode, null);
  } finally {
    other.kill();
  }
  await sleep(300);
  const again = await on("temp");
  assert.equal(again.ports.http, 18020);
  await post("temp", "stop");
});

test("바꿀 수 없는 포트가 사용 중이면 임시 포트 불가", async () => {
  const other = await occupy(18035);
  const v = await on("fixed");
  assert.equal(v.state, "conflict");
  assert.equal(v.canUseTemporary, false);
  other.kill();
  await post("fixed", "stop");
});

test("실패 원인 표시", async (t) => {
  await t.test("빌드 실패(AC-07)", async () => {
    const v = await on("badbuild");
    assert.equal(v.state, "failed");
    assert.ok((await json("/api/projects/badbuild/logs")).body.lines.includes("컴파일 오류"));
  });
  await t.test("bat 빌드의 실패 코드 유지", async () => {
    const v = await on("badbat");
    assert.ok(v.state === "failed" && v.error.includes("종료 코드 7"), v.error);
  });
  await t.test("시작 실패와 로그 비밀값 가림", async () => {
    const v = await on("badstart", "api");
    assert.equal(v.state, "failed");
    const text = (await json("/api/projects/badstart/logs")).body.lines.join("\n");
    assert.ok(text.includes("시작 실패 예시") && !text.includes("hunter2"), text);
  });
  await t.test("Mock으로 켰지만 실제 Mock이 아니면 종료", async () => {
    const v = await on("notmock");
    assert.ok(v.state === "failed" && v.error.includes("X-Mock-Mode"), v.error);
    assert.equal(await isOpen(18070), false);
  });
  await t.test("API로 켰는데 Mock으로 응답하면 종료", async () => {
    assert.equal((await on("liar", "api")).state, "failed");
  });
  await t.test("빌드 중 취소", async () => {
    await post("slow", "start", { mode: "mock" });
    await sleep(700);
    assert.equal((await view("slow")).state, "building");
    assert.equal((await post("slow", "stop")).body.state, "stopped");
  });
});

test("켤 수 없는 요청 거부(AC-10, 17)", async () => {
  assert.equal((await post("none", "start", { mode: "mock" })).status, 404);
  assert.equal((await post("plain", "start", { mode: "mock" })).status, 409);
  assert.equal((await post("mockonly", "start", { mode: "api" })).status, 409);
  assert.equal((await post("main", "start", { mode: "prod" })).status, 409);
  for (const id of ["dup1", "dup2"]) {
    const r = await post(id, "start", { mode: "mock" });
    assert.ok(r.status === 409 && r.body.message.includes("겹칩니다"), r.body.message);
  }
});

test("공백이 있는 bat 빌드 실행", async () => {
  const v = await on("batch");
  assert.equal(v.state, "running", v.error);
  assert.ok((await json("/api/projects/batch/logs")).body.lines.includes("batch-ok"));
  await post("batch", "stop");
});

test("동시 실행은 최대 4개", async () => {
  await Promise.all([1, 2, 3, 4].map((n) => on(`m${n}`)));
  const r = await post("m5", "start", { mode: "mock" });
  assert.ok(r.status === 409 && r.body.message.includes("4개"));
  await Promise.all([1, 2, 3, 4].map((n) => post(`m${n}`, "stop")));
});

test("허브가 비정상 종료해도 다음 시작 때 남은 서버를 정리하고, 기록을 남김", async () => {
  const env = { ...process.env, HUB_PORT: "18900", HUB_HOST: "127.0.0.1", HUB_PROJECTS: join(dir, "crash.json"), HUB_DATA: join(dir, "crash-data") };
  writeFileSync(env.HUB_PROJECTS, JSON.stringify({ projects: [entry("crash", 18120, { run: ["run.bat"] })] }));
  const main = fileURLToPath(new URL("../src/main.mjs", import.meta.url));
  const boot = async () => {
    const child = spawn(node, [main], { env, stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((r) => child.stdout.once("data", r));
    return child;
  };
  const running = join(env.HUB_DATA, "running.json");
  const first = await boot();
  await fetch("http://127.0.0.1:18900/api/projects/crash/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"mode":"mock"}' });
  for (let i = 0; i < 100 && !(existsSync(running) && readFileSync(running, "utf8").includes("crash") && (await isOpen(18120))); i += 1) await sleep(100);
  first.kill("SIGKILL");
  await sleep(300);
  assert.equal(await isOpen(18120), true, "허브만 죽고 서버는 남아 있어야 이 테스트가 의미 있음");
  const second = await boot();
  for (let i = 0; i < 100 && (await isOpen(18120)); i += 1) await sleep(100);
  assert.equal(await isOpen(18120), false);
  await killTree(second.pid);
  const audit = readFileSync(join(dir, "data/audit.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(audit.some((a) => a.action === "start" && a.id === "main" && a.ip === "127.0.0.1" && a.branch === "main" && a.result === "running"));
});
