// 프로젝트 등록 정보(projects.local.json). 파일을 고치면 다시 시작하지 않아도 반영
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

export const PROJECT_ID = /^[a-z0-9][a-z0-9-]{0,49}$/;
export const TEMP_PORTS = { from: 8900, to: 8990 };

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isCommand = (v) => Array.isArray(v) && v.length > 0 && v.every((a) => typeof a === "string" && a);
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const SPRING_GRADLE = (module) => ({
  build: ["gradlew.bat", module ? `:${module}:bootJar` : "bootJar", "--no-daemon", "--console=plain", "--init-script", "{hub}/gradle/hub.init.gradle", "--project-cache-dir", "{out}/cache", "-Porg.gradle.java.installations.paths={java}"],
  run: ["{java}/bin/java.exe", "-Dfile.encoding=UTF-8", "-Dstdout.encoding=UTF-8", "-Dstderr.encoding=UTF-8", "-jar", "{jar}"],
  libs: `build/${module ? module.replaceAll(":", "_") : "root"}/libs`,
});

// 켜기 설정. 틀리면 켜기만 막고 명세는 계속 보여준다
const parseServer = (p, hubPort) => {
  const errors = [];
  const modes = p.modes ?? [];
  if (!Array.isArray(modes) || modes.some((m) => m !== "mock" && m !== "api")) errors.push("modes에는 mock과 api만 쓸 수 있습니다.");
  if (p.type !== undefined && p.type !== "spring-gradle") errors.push("type은 spring-gradle만 쓸 수 있습니다.");
  if (p.module !== undefined && !/^[\w-]+(:[\w-]+)*$/.test(p.module)) errors.push("module 형식이 잘못되었습니다.");
  const preset = p.type === "spring-gradle" ? SPRING_GRADLE(p.module) : {};
  const build = p.build ?? preset.build ?? null;
  const run = p.run ?? preset.run ?? null;
  if (build !== null && !isCommand(build)) errors.push("build는 문자열 배열이어야 합니다.");
  const isShell = typeof run === "string" && run.trim() !== "";
  if (modes.length && !isCommand(run) && !isShell) errors.push("run(문자열 배열이나 명령 한 줄) 또는 type이 필요합니다.");

  const ports = {};
  if (p.ports !== undefined && !isObject(p.ports)) errors.push("ports는 객체여야 합니다.");
  else {
    for (const [name, value] of Object.entries(p.ports ?? {})) {
      const port = isObject(value) ? value.port : value;
      const env = isObject(value) ? value.env : name === "http" ? "SERVER_PORT" : undefined;
      if (!Number.isInteger(port) || port < 1024 || port >= 49152) errors.push(`${name} 포트는 1024~49151이어야 합니다.`);
      else if (port === hubPort) errors.push(`${name} 포트가 허브 포트(${hubPort})와 같습니다.`);
      else if (port >= TEMP_PORTS.from && port < TEMP_PORTS.to + 10) errors.push(`${name} 포트가 임시 포트 구간(${TEMP_PORTS.from}~${TEMP_PORTS.to + 9})에 있습니다.`);
      if (env !== undefined && !ENV_NAME.test(env)) errors.push(`${name} 포트의 env 이름이 잘못되었습니다.`);
      ports[name] = { port, env };
    }
    const numbers = Object.values(ports).map((v) => v.port);
    if (new Set(numbers).size !== numbers.length) errors.push("같은 포트가 두 번 있습니다.");
    const movable = Object.values(ports).filter((v) => v.env).map((v) => v.port % 10);
    if (new Set(movable).size !== movable.length) errors.push("바꿀 수 있는 포트끼리는 끝자리가 달라야 합니다.");
  }
  if (modes.length && !ports.http) errors.push("ports.http가 필요합니다.");

  const env = p.env ?? {};
  const mockEnv = p.mockEnv ?? {};
  for (const [name, values] of Object.entries({ env, mockEnv })) {
    if (!isObject(values) || Object.entries(values).some(([k, v]) => !ENV_NAME.test(k) || typeof v !== "string")) errors.push(`${name}는 이름과 문자열 값이어야 합니다.`);
  }
  const inheritEnv = p.inheritEnv ?? [];
  if (!Array.isArray(inheritEnv) || inheritEnv.some((n) => !ENV_NAME.test(n))) errors.push("inheritEnv는 환경 변수 이름 배열이어야 합니다.");
  if (p.readyCheck !== undefined && !/^\/(?!\/)\S*$/.test(p.readyCheck)) errors.push("readyCheck는 /로 시작하는 경로여야 합니다.");
  return { modes: Array.isArray(modes) ? modes : [], build, run, libs: preset.libs, ports, env, mockEnv, inheritEnv, readyCheck: p.readyCheck, errors };
};

export const createRegistry = (file, hubPort = 8000) => {
  let mtime = -1;
  let state = { projects: new Map(), errors: [] };

  const load = () => {
    let current;
    try {
      current = statSync(file).mtimeMs;
    } catch {
      mtime = -1;
      return { projects: new Map(), errors: ["projects.local.json이 없습니다. 하네스에서 명세를 게시하면 자동으로 만들어집니다."] };
    }
    if (current === mtime) return state;
    mtime = current;
    const projects = new Map();
    const errors = [];
    let config;
    try {
      config = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
      if (!Array.isArray(config.projects)) throw new Error("projects 배열이 없음");
    } catch (e) {
      return { projects, errors: [`projects.local.json을 읽을 수 없습니다: ${e.message}`] };
    }
    const javaHome = (config.javaHome ?? process.env.JAVA_HOME ?? "").replace(/[\\/]+$/, "");
    config.projects.forEach((p, i) => {
      const at = `${i + 1}번째 프로젝트`;
      if (!PROJECT_ID.test(p?.id ?? "")) errors.push(`${at}: id는 영문 소문자, 숫자, -만 쓸 수 있습니다.`);
      else if (projects.has(p.id)) errors.push(`${at}: id "${p.id}"가 중복됩니다.`);
      else if (typeof p.path !== "string" || !isAbsolute(p.path)) errors.push(`${p.id}: path는 절대 경로여야 합니다.`);
      else {
        const specFile = resolve(p.path, p.specPath ?? "docs/api/openapi.json");
        const rel = relative(p.path, specFile);
        if (rel.startsWith("..") || isAbsolute(rel)) errors.push(`${p.id}: specPath는 프로젝트 폴더 안이어야 합니다.`);
        else projects.set(p.id, { id: p.id, name: String(p.name ?? p.id), path: p.path, specFile, readmeFile: join(p.path, "docs/api/README.md"), javaHome, server: parseServer(p, hubPort) });
      }
    });
    // 포트가 겹치는 프로젝트는 양쪽 모두 켜기를 막는다
    const owners = new Map();
    for (const p of projects.values()) {
      for (const { port } of Object.values(p.server.ports)) {
        const other = owners.get(port);
        if (other && other !== p) {
          p.server.errors.push(`포트 ${port}가 "${other.name}"과 겹칩니다.`);
          other.server.errors.push(`포트 ${port}가 "${p.name}"과 겹칩니다.`);
        } else owners.set(port, p);
      }
    }
    return { projects, errors };
  };

  return () => {
    state = load();
    return state;
  };
};
