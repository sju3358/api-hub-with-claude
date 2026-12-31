// 프로젝트 서버 빌드, 실행, 종료. 허브가 실행한 프로세스만 종료한다
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readGit } from "./git.mjs";
import { createLog } from "./logs.mjs";
import { bindError, killTree, listeners, processes, tree, usageOf } from "./procs.mjs";
import { TEMP_PORTS } from "./registry.mjs";

const hubRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const ACTIVE = new Set(["building", "starting", "running", "stopping"]);
const MODE_NAMES = { mock: "Mock 모드", api: "API 모드" };
// PC에 남아 있는 환경 변수로 실제 장비나 운영 서버에 연결되지 않도록, 실행에 필요한 것만 넘긴다
const BASE_ENV = new Set(["SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "COMSPEC", "PATH", "PATHEXT", "TEMP", "TMP", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "COMMONPROGRAMFILES", "USERNAME", "COMPUTERNAME", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS", "GRADLE_USER_HOME"]);
// 시간 안에 끝나지 않으면 null. 타이머가 남아 허브 종료를 막지 않게 정리한다
const within = (promise, ms) => {
  let timer;
  return Promise.race([promise, new Promise((r) => { timer = setTimeout(r, ms, null); })]).finally(() => clearTimeout(timer));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class ServerError extends Error {
  constructor(message) {
    super(message);
    this.status = 409;
  }
}

// .bat은 cmd로만 실행할 수 있다. call이 없으면 gradlew.bat의 실패 코드가 0으로 바뀐다. 명령은 등록 파일에만 있고 웹에서 받지 않는다
const launch = (command, options) => {
  if (typeof command === "string") return spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${command}"`], { ...options, windowsVerbatimArguments: true });
  if (!/\.(bat|cmd)$/i.test(command[0])) return spawn(command[0], command.slice(1), options);
  const line = command.map((a) => `"${a}"`).join(" ");
  return spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"call ${line}"`], { ...options, windowsVerbatimArguments: true });
};

const probe = (port, path) =>
  new Promise((done) => {
    const req = request({ host: "127.0.0.1", port, path, timeout: 5000, agent: false }, (res) => {
      done({ status: res.statusCode, mock: res.headers["x-mock-mode"] === "true" });
      res.destroy();
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => done(null));
    req.end();
  });

export const createServers = ({ registry, dataDir, maxActive = 4, buildTimeout = 15 * 60_000, startTimeout = 3 * 60_000 }) => {
  const states = new Map();
  const runningFile = join(dataDir, "running.json");
  mkdirSync(dataDir, { recursive: true });

  const stateOf = (id) => {
    if (!states.has(id)) states.set(id, { state: "stopped", log: createLog() });
    return states.get(id);
  };
  const nameOf = (id) => registry().projects.get(id)?.name ?? id;

  const audit = (entry) => {
    try {
      appendFileSync(join(dataDir, "audit.log"), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
    } catch (e) {
      console.error(`기록 실패: ${e.message}`);
    }
  };

  // 허브가 비정상 종료하면 직접 켠 프로세스는 Windows가 함께 끝내지만, .bat 등을 거쳐 켜진 하위 프로세스는 남는다.
  // 다음 시작 때 정리할 수 있게 준비가 끝난 서버의 모든 PID와 생성 시각을 남긴다
  const tracked = new Map();
  const saveTracked = () => writeFileSync(runningFile, JSON.stringify([...tracked.values()].flat()));
  const track = async (id, child) => {
    const list = await processes();
    if (!list || child.exitCode !== null || child.signalCode !== null) return;
    tracked.set(id, tree(list, child.pid).map(({ pid, created }) => ({ id, pid, created })));
    saveTracked();
    child.once("exit", () => {
      tracked.delete(id);
      saveTracked();
    });
  };
  const cleanUp = async () => {
    if (!existsSync(runningFile)) return;
    let left = [];
    try {
      left = JSON.parse(readFileSync(runningFile, "utf8"));
    } catch {
      // 쓰다가 중단된 파일은 버린다
    }
    if (left.length) {
      const list = await processes();
      if (!list) return;
      for (const { id, pid, created } of left) {
        // PID는 재사용될 수 있으므로 생성 시각까지 같을 때만 종료
        if (list.get(pid)?.created !== created) continue;
        await killTree(pid);
        audit({ action: "cleanup", id, pid });
      }
    }
    rmSync(runningFile, { force: true });
  };
  const ready = cleanUp().catch((e) => console.error(`이전 서버 정리 실패: ${e.message}`));

  const claimedBy = (port, exceptId) => {
    for (const [id, s] of states) if (id !== exceptId && ACTIVE.has(s.state) && Object.values(s.ports ?? {}).includes(port)) return id;
    return null;
  };

  // 사용 중인 포트와 원인
  const findConflicts = async (id, ports, movable) => {
    const used = await listeners();
    const found = [];
    for (const [name, port] of Object.entries(ports)) {
      const owner = claimedBy(port, id);
      const pid = used.get(port);
      const error = owner || pid !== undefined ? null : await bindError(port);
      if (owner) found.push({ name, port, project: nameOf(owner) });
      else if (pid !== undefined) found.push({ name, port, pid });
      else if (error) found.push({ name, port, reserved: error === "EACCES" });
    }
    if (found.some((c) => c.pid !== undefined)) {
      const list = await processes();
      for (const c of found) if (c.pid !== undefined) c.process = list?.get(c.pid)?.name ?? "알 수 없음";
    }
    return found.map((c) => ({ ...c, movable: movable.includes(c.name) }));
  };

  const temporaryPorts = async (id, server) => {
    const used = await listeners();
    const movable = Object.entries(server.ports).filter(([, v]) => v.env);
    const busy = [];
    for (let base = TEMP_PORTS.from; base <= TEMP_PORTS.to; base += 10) {
      const picked = movable.map(([name, v]) => [name, base + (v.port % 10)]);
      let blocked = null;
      for (const [, port] of picked) if (used.has(port) || claimedBy(port, id) || (await bindError(port))) blocked ??= port;
      if (blocked === null) return Object.fromEntries(picked);
      busy.push(blocked);
    }
    throw new ServerError(`임시 포트가 모두 사용 중입니다: ${busy.join(", ")}`);
  };

  const kill = async (child) => {
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise((r) => child.once("exit", r));
    await killTree(child.pid);
    await within(exited, 10_000);
  };

  const environment = (project, mode, ports) => {
    const env = {};
    for (const [k, v] of Object.entries(process.env)) if (BASE_ENV.has(k.toUpperCase())) env[k] = v;
    if (project.javaHome) env.JAVA_HOME = project.javaHome;
    if (mode === "api") {
      for (const name of project.server.inheritEnv) {
        if (process.env[name] === undefined) throw new ServerError(`환경 변수 ${name}이 허브에 없습니다.`);
        env[name] = process.env[name];
      }
      Object.assign(env, project.server.env);
    } else Object.assign(env, project.server.mockEnv);
    for (const [name, { env: variable }] of Object.entries(project.server.ports)) if (variable) env[variable] = String(ports[name]);
    env.MOCK_MODE = String(mode === "mock");
    return env;
  };

  const spawnStep = (id, s, run, command, project, env) => {
    let target = command;
    if (typeof command !== "string") {
      const local = resolve(project.path, command[0]);
      target = [existsSync(local) ? local : command[0], ...command.slice(1)];
    }
    const child = launch(target, { cwd: project.path, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    s.log.attach(child.stdout);
    s.log.attach(child.stderr);
    run.child = child;
    // close는 로그를 끝까지 받은 뒤 온다. 하위 프로세스가 출력을 잡고 있으면 오지 않을 수 있어 exit도 함께 본다
    run.exited = new Promise((done) => {
      child.once("error", (e) => done({ error: e.message }));
      child.once("close", (code) => done({ code }));
      child.once("exit", (code) => setTimeout(done, 1000, { code }));
    });
    return child;
  };

  const execute = async (project, s, run) => {
    const { id, server } = project;
    const movable = Object.entries(server.ports).filter(([, v]) => v.env).map(([k]) => k);
    const stopped = () => run.cancelled;
    const conflict = async () => {
      const conflicts = await findConflicts(id, s.ports, movable);
      if (stopped() || !conflicts.length) return false;
      Object.assign(s, { state: "conflict", conflicts, canUseTemporary: conflicts.every((c) => c.movable), error: null });
      s.log.add(`포트 사용 중: ${conflicts.map((c) => c.port).join(", ")}`);
      return true;
    };

    await ready;
    s.ports = Object.fromEntries(Object.entries(server.ports).map(([k, v]) => [k, v.port]));
    if (run.temporary) Object.assign(s.ports, await temporaryPorts(id, server));
    if (stopped() || (await conflict())) return;

    const out = join(dataDir, "run", id);
    mkdirSync(out, { recursive: true });
    const env = environment(project, run.mode, s.ports);
    const fill = (command, extra = {}) => {
      const values = { hub: hubRoot, out, project: project.path, java: project.javaHome, ...extra };
      return command.map((a) => a.replace(/\{(hub|out|project|java|jar)\}/g, (all, k) => {
        if (!values[k]) throw new ServerError(k === "java" ? "JDK 경로가 없습니다. JAVA_HOME 또는 projects.local.json의 javaHome을 설정하세요." : `${all} 값을 정할 수 없습니다.`);
        return values[k];
      }));
    };

    s.git = await readGit(project.path);
    if (stopped()) return;
    if (server.build) {
      // 이전 버전 이름의 파일을 실행하지 않도록 비우고 빌드
      if (server.libs) rmSync(join(out, server.libs), { recursive: true, force: true });
      s.log.add("빌드 시작");
      const { MOCK_MODE: _, ...buildEnv } = environment(project, "mock", s.ports);
      spawnStep(id, s, run, fill(server.build), project, { ...buildEnv, HUB_OUT: join(out, "build") });
      const result = await within(run.exited, buildTimeout);
      if (stopped()) return;
      if (!result) {
        await kill(run.child);
        throw new ServerError("빌드 시간이 초과되었습니다.");
      }
      if (result.error || result.code !== 0) throw new ServerError(`빌드에 실패했습니다. ${result.error ?? `종료 코드 ${result.code}`}`);
      s.log.add("빌드 완료");
      if (await conflict()) return;
      if (stopped()) return;
    }

    let jar;
    if (server.libs) {
      const libs = join(out, server.libs);
      const jars = existsSync(libs) ? readdirSync(libs).filter((f) => f.endsWith(".jar") && !f.endsWith("-plain.jar")) : [];
      if (jars.length !== 1) throw new ServerError(`실행할 jar를 정할 수 없습니다. 찾은 파일: ${jars.join(", ") || "없음"}`);
      jar = join(libs, jars[0]);
    }
    const command = typeof server.run === "string" ? server.run : fill(server.run, { jar });
    s.state = "starting";
    s.log.add(`${MODE_NAMES[run.mode]}로 실행: ${typeof command === "string" ? command : basename(command[0])}, 포트 ${Object.values(s.ports).join(", ")}`);
    spawnStep(id, s, run, command, project, env);
    let ended = null;
    run.exited.then((r) => { ended = r; });
    const deadline = Date.now() + startTimeout;
    let response = null;
    while (!stopped() && !ended && Date.now() < deadline) {
      response = await probe(s.ports.http, server.readyCheck ?? "/");
      if (response && (!server.readyCheck || response.status < 400)) break;
      response = null;
      await sleep(500);
    }
    if (stopped()) return;
    if (ended) {
      if (await conflict()) return;
      if (stopped()) return;
      throw new ServerError(`서버가 시작하지 못하고 종료되었습니다. ${ended.error ?? `종료 코드 ${ended.code}`}`);
    }
    const reject = async (message) => {
      await kill(run.child);
      if (!stopped()) throw new ServerError(message);
    };
    if (!response) return reject("준비 확인 시간이 초과되었습니다.");
    // 화면에 표시한 모드와 실제 모드가 다르면 실제 DB나 장비를 건드릴 수 있으므로 켜지 않는다
    if (run.mode === "mock" && !response.mock) return reject("Mock 모드로 켰지만 응답에 X-Mock-Mode: true가 없습니다. 프로젝트의 Mock 모드 구현을 확인하세요.");
    if (run.mode === "api" && response.mock) return reject("API 모드로 켰지만 Mock 모드로 응답합니다.");
    track(id, run.child).catch((e) => console.error(`실행 기록 실패: ${e.message}`));
    s.state = "running";
    s.startedAt = new Date().toISOString();
    s.log.add("준비 완료");
    run.exited.then((r) => {
      if (run !== s.run || run.cancelled || s.state !== "running") return;
      Object.assign(s, { state: "failed", error: `실행 중이던 서버가 종료되었습니다. 종료 코드 ${r.code}` });
      audit({ action: "exit", id, code: r.code });
    });
  };

  const start = (id, { mode, temporary = false }, ip) => {
    const project = registry().projects.get(id);
    const s = stateOf(id);
    if (!["mock", "api"].includes(mode)) throw new ServerError("모드는 mock 또는 api여야 합니다.");
    if (s.state === "stopping") throw new ServerError("끄는 중입니다. 잠시 뒤 다시 시도하세요.");
    if (ACTIVE.has(s.state)) {
      if (s.mode === mode) return;
      throw new ServerError(`이미 ${MODE_NAMES[s.mode]}로 켜져 있습니다. 끈 뒤 다시 켜세요.`);
    }
    if (project.server.errors.length) throw new ServerError(`등록 정보 오류: ${project.server.errors.join(" ")}`);
    if (!project.server.modes.includes(mode)) throw new ServerError(`이 프로젝트는 ${MODE_NAMES[mode]}로 켤 수 없습니다.`);
    const active = [...states].filter(([, v]) => ACTIVE.has(v.state)).map(([k]) => nameOf(k));
    if (active.length >= maxActive) throw new ServerError(`동시에 ${maxActive}개까지 켤 수 있습니다. 먼저 끌 서버를 고르세요: ${active.join(", ")}`);

    // 여기까지 기다리는 작업이 없으므로 동시에 눌러도 한 번만 실행된다
    const run = { mode, temporary, cancelled: false, child: null };
    const inherited = Object.fromEntries(project.server.inheritEnv.map((n) => [n, process.env[n] ?? ""]));
    Object.assign(s, { state: "building", mode, temporary, run, ports: {}, git: null, conflicts: [], canUseTemporary: false, error: null, startedAt: null, log: createLog({ ...inherited, ...project.server.env }) });
    run.done = execute(project, s, run)
      .catch(async (e) => {
        if (!(e instanceof ServerError)) console.error(e);
        await kill(run.child);
        if (run.cancelled) return;
        Object.assign(s, { state: "failed", error: e instanceof ServerError ? e.message : `허브 내부 오류: ${e.message}` });
        s.log.add(s.error);
      })
      .finally(() => audit({ action: "start", id, ip, mode, temporary, branch: s.git?.branch, commit: s.git?.commit, result: run.cancelled ? "cancelled" : s.state }));
  };

  const stop = async (id, ip) => {
    const s = stateOf(id);
    if (s.state === "stopping") return s.stopping;
    if (!ACTIVE.has(s.state)) {
      Object.assign(s, { state: "stopped", error: null, conflicts: [] });
      return undefined;
    }
    const { run } = s;
    run.cancelled = true;
    s.state = "stopping";
    s.stopping = (async () => {
      await kill(run.child);
      await run.done;
      let left = [];
      for (let i = 0; i < 20; i += 1) {
        const used = await listeners();
        left = Object.values(s.ports).filter((p) => used.has(p));
        if (!left.length || !run.child) break;
        await sleep(500);
      }
      if (left.length && run.child) Object.assign(s, { state: "failed", error: `서버를 껐지만 포트 ${left.join(", ")}가 아직 사용 중입니다.` });
      else Object.assign(s, { state: "stopped", error: null });
      s.log.add(s.error ?? "종료");
      audit({ action: "stop", id, ip, result: s.state });
    })();
    return s.stopping;
  };

  const restart = async (id, ip) => {
    const s = stateOf(id);
    if (s.state !== "running") throw new ServerError("실행 중인 서버만 재시작할 수 있습니다.");
    const { mode } = s;
    await stop(id, ip);
    start(id, { mode }, ip);
  };

  const view = async (project, currentGit) => {
    const s = stateOf(project.id);
    const active = ACTIVE.has(s.state);
    const pids = [...states.values()].filter((v) => ["building", "starting", "running"].includes(v.state) && v.run.child?.pid).map((v) => v.run.child.pid);
    const usage = active && s.run.child?.pid ? (await usageOf(pids)).get(s.run.child.pid) ?? null : null;
    return {
      state: s.state,
      modes: project.server.modes,
      configErrors: project.server.errors,
      fixedPorts: Object.fromEntries(Object.entries(project.server.ports).map(([k, v]) => [k, v.port])),
      mode: s.mode ?? null,
      temporary: active && s.temporary,
      ports: active ? s.ports : {},
      startedAt: active ? s.startedAt : null,
      git: active ? s.git : null,
      restartNeeded: s.state === "running" && Boolean(s.git && currentGit) && (s.git.branch !== currentGit.branch || s.git.commit !== currentGit.commit),
      error: s.error ?? null,
      conflicts: s.state === "conflict" ? s.conflicts : [],
      canUseTemporary: s.state === "conflict" && s.canUseTemporary,
      usage,
    };
  };

  const httpPort = (id) => {
    const s = stateOf(id);
    return s.state === "running" ? s.ports.http : null;
  };

  // 꺼져 있으면 켰을 때 쓸 포트
  const portOf = (project) => {
    const s = stateOf(project.id);
    return (ACTIVE.has(s.state) ? s.ports.http : null) ?? project.server.ports.http?.port ?? null;
  };

  // Socket.IO 포트를 따로 등록하지 않았으면 HTTP와 같은 포트를 쓰는 서버로 본다
  const socketPort = (id) => {
    const s = stateOf(id);
    return s.state === "running" ? s.ports.socket ?? s.ports.http : null;
  };

  return { ready, start, stop, restart, view, httpPort, portOf, socketPort, logs: (id) => stateOf(id).log.lines, stopAll: () => Promise.all([...states.keys()].filter((id) => ACTIVE.has(states.get(id).state)).map((id) => stop(id, "hub"))) };
};
