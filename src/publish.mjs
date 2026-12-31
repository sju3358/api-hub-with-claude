// 하네스가 실행하는 게시 명령. 허브 서버가 꺼져 있어도 동작
// 표준 입력: { id, name, path, stage, branch, commit, openapi, readme }
// 표준 출력: { registered, changed } 또는 { error, detail }. 실패하면 exit 1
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

// 등록할 내용을 만들되 저장은 하지 않음. 명세가 거부되면 등록도 남기지 않기 위함
const prepareRegistry = ({ id, name, path }) => {
  const config = existsSync(registryFile) ? JSON.parse(readFileSync(registryFile, "utf8").replace(/^\uFEFF/, "")) : { projects: [] };
  if (!Array.isArray(config.projects)) throw new Error("projects.local.json에 projects 배열이 없음");
  const byId = config.projects.find((p) => p.id === id);
  if (byId) {
    if (!samePath(byId.path, path)) throw new Error(`ID "${id}"는 다른 폴더(${byId.path})가 쓰고 있음. 다른 ID를 쓰거나 허브의 projects.local.json을 고쳐야 함`);
    return null;
  }
  const byPath = config.projects.find((p) => typeof p.path === "string" && samePath(p.path, path));
  if (byPath) throw new Error(`이 폴더는 이미 ID "${byPath.id}"로 등록됨. docs/project.md의 허브 프로젝트 ID를 맞춰야 함`);
  config.projects.push({ id, name: name || id, path: path.replace(/\\/g, "/") });
  return config;
};

const main = async () => {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!PROJECT_ID.test(input.id ?? "")) throw new Error("허브 프로젝트 ID는 영문 소문자, 숫자, -만 쓸 수 있음");
  if (typeof input.path !== "string" || !isAbsolute(input.path)) throw new Error("path는 절대 경로여야 함");
  await lock();
  try {
    const config = prepareRegistry(input);
    const { problems, changed } = createSpecStore(dataDir).publish(input.id, input);
    if (problems) return { error: "명세가 작성 규칙에 맞지 않음", detail: problems };
    if (config) {
      writeFileSync(`${registryFile}.tmp`, `${JSON.stringify(config, null, 2)}\n`);
      renameSync(`${registryFile}.tmp`, registryFile);
    }
    return { registered: Boolean(config), changed };
  } finally {
    rmSync(lockFile, { force: true });
  }
};

const result = await main().catch((e) => ({ error: e.message }));
console.log(JSON.stringify(result));
process.exitCode = result.error ? 1 : 0;
