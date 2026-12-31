// 하네스가 실행하는 게시 명령. 허브 서버가 꺼져 있어도 동작
// 표준 입력: { id, name, path, stage, branch, commit, openapi, readme, mock? }
//   mock: { command, portEnv, socketPortEnv, env }. 있으면 켜기 설정을 자동으로 등록. API 모드는 프로젝트 설정 파일 그대로 실행
// 표준 출력: { registered, changed, mockPort } 또는 { error, detail }. 실패하면 exit 1
import { closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECT_ID } from "./registry.mjs";
import { createSpecStore } from "./specs.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const registryFile = process.env.HUB_PROJECTS ?? join(root, "projects.local.json");
const dataDir = process.env.HUB_DATA ?? join(root, "data");
const lockFile = `${registryFile}.lock`;

const samePath = (a, b) => {
  const norm = (p) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
  return norm(a) === norm(b);
};

// 여러 프로젝트가 동시에 게시해도 등록 정보와 이력이 섞이지 않게 함. 1분이 지난 잠금은 중단된 것으로 봄
const lock = async () => {
  for (let i = 0; i < 100; i += 1) {
    try {
      closeSync(openSync(lockFile, "wx"));
      return;
    } catch (e) {
      if (e.code !== "EEXIST" && e.code !== "EPERM") throw e;
      try {
        if (Date.now() - statSync(lockFile).mtimeMs > 60_000) rmSync(lockFile, { force: true });
      } catch {
        // 그 사이 잠금이 풀림
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error("다른 게시가 끝나지 않아 중단함");
};

const PORTS = { from: 8010, to: 8890 };
const freePort = (projects) => {
  const used = new Set(projects.flatMap((p) => Object.values(p.ports ?? {}).map((v) => v?.port ?? v)));
  for (let port = PORTS.from; port <= PORTS.to; port += 10) if (![...used].some((u) => u >= port && u < port + 10)) return port;
  throw new Error(`배정할 포트가 없음(${PORTS.from}~${PORTS.to})`);
};

// 사람이 적은 켜기 설정은 건드리지 않고, 자동으로 만든 설정(auto)만 최신 값으로 바꾼다. 포트는 한번 정하면 유지
const configureMock = (config, entry, mock) => {
  if (!mock?.command || (!entry.auto && ["modes", "ports", "type", "run"].some((k) => entry[k] !== undefined))) return false;
  const before = JSON.stringify(entry);
  const port = entry.ports?.http?.port ?? freePort(config.projects);
  const boot = /gradlew(?:\.bat)?\s.*?(?::([\w:-]+):)?boot(?:Jar|Run)\b/.exec(mock.command);
  for (const k of ["type", "module", "run"]) delete entry[k];
  Object.assign(entry, { auto: true, modes: ["mock", "api"], ports: { http: { port, env: mock.portEnv || "SERVER_PORT" } }, mockEnv: mock.env ?? {} });
  if (mock.socketPortEnv) entry.ports.socket = { port: port + 1, env: mock.socketPortEnv };
  if (boot && existsSync(join(entry.path, "gradlew.bat"))) Object.assign(entry, { type: "spring-gradle" }, boot[1] ? { module: boot[1] } : {});
  else entry.run = mock.command;
  return JSON.stringify(entry) !== before;
};

// 등록할 내용을 만들되 저장은 하지 않음. 명세가 거부되면 등록도 남기지 않기 위함
const prepareRegistry = ({ id, name, path, mock }) => {
  const config = existsSync(registryFile) ? JSON.parse(readFileSync(registryFile, "utf8").replace(/^\uFEFF/, "")) : { projects: [] };
  if (!Array.isArray(config.projects)) throw new Error("projects.local.json에 projects 배열이 없음");
  const byId = config.projects.find((p) => p.id === id);
  if (byId) {
    if (!samePath(byId.path, path)) throw new Error(`ID "${id}"는 다른 폴더(${byId.path})가 쓰고 있음. 다른 ID를 쓰거나 허브의 projects.local.json을 고쳐야 함`);
    const changed = configureMock(config, byId, mock);
    return { config: changed ? config : null, registered: false, mockPort: changed ? byId.ports.http.port : null };
  }
  const byPath = config.projects.find((p) => typeof p.path === "string" && samePath(p.path, path));
  if (byPath) throw new Error(`이 폴더는 이미 ID "${byPath.id}"로 등록됨. docs/project.md의 허브 프로젝트 ID를 맞춰야 함`);
  const entry = { id, name: name || id, path: path.replace(/\\/g, "/") };
  config.projects.push(entry);
  const changed = configureMock(config, entry, mock);
  return { config, registered: true, mockPort: changed ? entry.ports.http.port : null };
};

const main = async () => {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!PROJECT_ID.test(input.id ?? "")) throw new Error("허브 프로젝트 ID는 영문 소문자, 숫자, -만 쓸 수 있음");
  if (typeof input.path !== "string" || !isAbsolute(input.path)) throw new Error("path는 절대 경로여야 함");
  await lock();
  try {
    const { config, registered, mockPort } = prepareRegistry(input);
    const { problems, changed } = createSpecStore(dataDir).publish(input.id, input);
    if (problems) return { error: "명세가 작성 규칙에 맞지 않음", detail: problems };
    if (config) {
      writeFileSync(`${registryFile}.tmp`, `${JSON.stringify(config, null, 2)}\n`);
      renameSync(`${registryFile}.tmp`, registryFile);
    }
    return { registered, changed, ...(mockPort && { mockPort }) };
  } finally {
    rmSync(lockFile, { force: true });
  }
};

const result = await main().catch((e) => ({ error: e.message }));
console.log(JSON.stringify(result));
process.exitCode = result.error ? 1 : 0;
