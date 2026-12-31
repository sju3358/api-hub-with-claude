// 자동 등록된 설정으로 실제 Socket.IO 서버를 켜고 허브를 거쳐 주고받는 테스트
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { io } from "socket.io-client";
import { closeHelper } from "../src/procs.mjs";
import { createHub } from "../src/server.mjs";

const dir = mkdtempSync(join(os.tmpdir(), "hub-realtime-"));
const configFile = join(dir, "projects.json");
const project = join(dir, "sample project");
const openapi = JSON.parse(readFileSync(new URL("sample.openapi.json", import.meta.url), "utf8"));
const mock = { command: `"${process.execPath}" realtime.mjs`, portEnv: "PORT", socketPortEnv: "SOCKET_PORT", env: { DB_URL: "blocked", HUB_PACKAGE: fileURLToPath(new URL("../package.json", import.meta.url)) } };
const publish = (input = {}) =>
  new Promise((done) => {
    const p = spawn(process.execPath, [fileURLToPath(new URL("../src/publish.mjs", import.meta.url))], { env: { ...process.env, HUB_PROJECTS: configFile, HUB_DATA: join(dir, "data") } });
    let out = "";
    p.stdout.on("data", (d) => { out += d; });
    p.on("close", () => done(JSON.parse(out)));
    p.stdin.end(JSON.stringify({ id: "live", name: "실시간", path: project, stage: "designed", openapi, mock, ...input }));
  });
const entryOf = (id) => JSON.parse(readFileSync(configFile, "utf8")).projects.find((p) => p.id === id);
const change = (fn) => {
  const config = JSON.parse(readFileSync(configFile, "utf8"));
  fn(config.projects);
  writeFileSync(configFile, JSON.stringify(config));
};
let server;
let base;
before(async () => {
  cpSync(fileURLToPath(new URL("sample-backend", import.meta.url)), project, { recursive: true });
  server = createHub({ registryFile: configFile, dataDir: join(dir, "data") });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await server.servers.stopAll();
  server.close();
  server.closeAllConnections();
  closeHelper();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test("Mock 설정 자동 등록: 설계 단계에도 등록하고, 포트를 유지하며, 직접 적은 설정은 그대로", async () => {
  const manual = { id: "manual", path: join(dir, "manual"), modes: ["mock", "api"], run: ["a.exe"], ports: { http: 8010, socket: { port: 8021, env: "S" } } };
  writeFileSync(configFile, JSON.stringify({ projects: [manual] }));
  assert.equal((await publish({ id: "manual", path: manual.path })).mockPort, undefined);
  assert.deepEqual(entryOf("manual"), manual);

  assert.equal((await publish()).mockPort, 8030);
  assert.deepEqual(entryOf("live").ports, { http: { port: 8030, env: "PORT" }, socket: { port: 8031, env: "SOCKET_PORT" } });
  assert.equal(entryOf("live").run, mock.command);
  assert.deepEqual([entryOf("live").modes, entryOf("live").env], [["mock", "api"], undefined]);
  assert.equal((await publish()).mockPort, undefined);
  assert.equal((await publish({ mock: { ...mock, env: { A: "1" } } })).mockPort, 8030);
  assert.deepEqual(entryOf("live").mockEnv, { A: "1" });
  await publish();

  const gradle = join(dir, "gradle");
  mkdirSync(gradle);
  writeFileSync(join(gradle, "gradlew.bat"), "");
  const spring = { command: ".\\gradlew.bat :app:api:bootJar -q && java -jar x.jar" };
  assert.equal((await publish({ id: "spring", path: gradle, mock: spring })).mockPort, 8040);
  assert.deepEqual([entryOf("spring").type, entryOf("spring").module, entryOf("spring").run, entryOf("spring").ports.http.env], ["spring-gradle", "app:api", undefined, "SERVER_PORT"]);
  await publish({ id: "spring", path: gradle, mock: { command: "./gradlew bootRun" } });
  assert.equal(entryOf("spring").module, undefined);
  assert.equal((await publish({ id: "none", path: join(dir, "none"), mock: undefined })).registered, true);
  assert.equal(entryOf("none").modes, undefined);
});

test("Socket.IO: 허브를 거쳐 연결하고 이벤트와 응답을 주고받음", async (t) => {
  // 다른 프로그램과 겹치지 않는 테스트용 포트
  change((all) => { const p = all.find((x) => x.id === "live"); p.ports.http.port = 18310; p.ports.socket.port = 18311; });
  const connect = (options = {}) => io(base, { path: "/socket/live/socket.io", transports: ["websocket"], reconnection: false, forceNew: true, ...options });
  const outcome = (s) => new Promise((done) => { s.once("connect", () => done("connected")); s.once("connect_error", () => done("rejected")); });
  const off = connect();
  assert.equal(await outcome(off), "rejected");

  const start = await fetch(`${base}/api/projects/live/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"mode":"mock"}' });
  assert.equal(start.status, 200);
  let view;
  for (let i = 0; i < 100; i += 1) {
    view = (await (await fetch(`${base}/api/projects/live`)).json()).server;
    if (["running", "failed", "conflict"].includes(view.state)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(view.state, "running", view.error);

  await t.test("연결과 응답", async () => {
    const s = connect({ auth: { token: "t" }, extraHeaders: { Origin: base } });
    const first = new Promise((r) => { s.once("sample:changed", r); });
    assert.equal(await outcome(s), "connected");
    assert.deepEqual(await first, { id: 1, token: "t", origin: null });
    assert.equal(await s.timeout(3000).emitWithAck("sample:watch", 1), true);
    s.disconnect();
  });
  await t.test("다른 사이트와 외부 도메인, 없는 프로젝트 거부", async () => {
    assert.equal(await outcome(connect({ extraHeaders: { Origin: "http://evil.example" } })), "rejected");
    assert.equal(await outcome(connect({ extraHeaders: { Host: "evil.example" } })), "rejected");
    assert.equal(await outcome(connect({ path: "/socket/nope/socket.io" })), "rejected");
  });
});
