// Windows 프로세스와 포트 조회, 프로세스 종료
import { execFile, spawn } from "node:child_process";
import { createServer } from "node:net";
import os from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "procs.ps1");
let helper = null;
let waiting = [];
let pending = null;

const failAll = () => {
  for (const w of waiting) w(null);
  waiting = [];
  helper = null;
};

const startHelper = () => {
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  child.on("error", failAll);
  child.on("exit", () => helper === child && failAll());
  child.stdin.on("error", () => {});
  createInterface({ input: child.stdout }).on("line", (line) => {
    let rows = null;
    try {
      rows = JSON.parse(line);
    } catch {
      // 읽지 못한 결과는 실패로 처리
    }
    waiting.shift()?.(rows);
  });
  // 이 도우미 때문에 허브가 종료되지 못하는 일이 없게 함
  child.unref();
  child.stdin.unref?.();
  child.stdout.unref?.();
  return child;
};

// PID → { pid, parent, name, memory, cpu(100ns), created }. 조회에 실패하면 null
export const processes = () => {
  pending ??= new Promise((done) => {
    helper ??= startHelper();
    const timer = setTimeout(() => {
      helper?.kill();
      done(null);
    }, 15_000);
    waiting.push((rows) => {
      clearTimeout(timer);
      done(rows && new Map(rows.map(([pid, parent, name, memory, cpu, created]) => [pid, { pid, parent, name, memory, cpu, created }])));
    });
    helper.stdin.write("\n");
  }).finally(() => { pending = null; });
  return pending;
};

export const closeHelper = () => helper?.kill();

// 자신과 하위 프로세스. PID가 재사용될 수 있어 부모보다 먼저 만들어진 프로세스는 제외
export const tree = (list, pid) => {
  const found = [];
  const visit = (p) => {
    if (!p || found.includes(p)) return;
    found.push(p);
    for (const c of list.values()) if (c.parent === p.pid && BigInt(c.created || 0) >= BigInt(p.created || 0)) visit(c);
  };
  visit(list.get(pid));
  return found;
};

const cores = os.cpus().length;
let lastSample = { at: 0, value: new Map() };
let lastCpu = new Map();

// 서버별 CPU(PC 전체 대비 %)와 메모리. 여러 화면이 함께 봐도 3초에 한 번만 조회
export const usageOf = async (pids) => {
  if (!pids.length) return new Map();
  if (Date.now() - lastSample.at >= 3000 || pids.some((p) => !lastSample.value.has(p))) {
    const list = await processes();
    if (!list) return new Map();
    const at = Date.now();
    const cpuNow = new Map();
    const value = new Map();
    for (const pid of pids) {
      const all = tree(list, pid);
      const memory = all.reduce((n, p) => n + p.memory, 0);
      let used = 0;
      let known = false;
      for (const p of all) {
        const key = `${p.pid}:${p.created}`;
        cpuNow.set(key, { cpu: p.cpu, at });
        const old = lastCpu.get(key);
        if (old && at > old.at) {
          known = true;
          used += (p.cpu - old.cpu) / 10_000 / (at - old.at);
        }
      }
      value.set(pid, { memory, cpu: known ? Math.round((used / cores) * 1000) / 10 : null });
    }
    lastCpu = cpuNow;
    lastSample = { at, value };
  }
  return lastSample.value;
};

// 사용 중인 TCP 포트 → PID. 상태 글자는 Windows 언어에 따라 다를 수 있어 외부 주소의 포트 0으로 구분
export const listeners = () =>
  new Promise((done, fail) => {
    execFile("netstat.exe", ["-ano", "-p", "TCP"], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, v4) => {
      if (err) return fail(err);
      execFile("netstat.exe", ["-ano", "-p", "TCPv6"], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err6, v6) => {
        const map = new Map();
        for (const line of `${v4}\n${err6 ? "" : v6}`.split("\n")) {
          const m = /^\s*TCP\s+\S+:(\d+)\s+(?:0\.0\.0\.0|\[::\]):0\s+\S+\s+(\d+)\s*$/.exec(line);
          if (m && !map.has(Number(m[1]))) map.set(Number(m[1]), Number(m[2]));
        }
        done(map);
      });
    });
  });

// 실제로 열어 봐야 알 수 있는 실패(Windows 예약 구간 등)의 오류 코드. 열 수 있으면 null
export const bindError = (port) =>
  new Promise((done) => {
    const s = createServer();
    s.once("error", (e) => done(e.code));
    s.listen({ port, host: "0.0.0.0", exclusive: true }, () => s.close(() => done(null)));
  });

export const killTree = (pid) => new Promise((done) => execFile("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => done()));
