// PC 전체 CPU·메모리·디스크 사용량
import { statfs } from "node:fs/promises";
import { createSocket } from "node:dgram";
import os from "node:os";
import { parse, resolve } from "node:path";

// 다른 PC에서 접속할 때 쓰는 이 PC의 주소. 연결 경로만 조회하고 실제로 보내지는 않으므로 VPN 등 다른 어댑터와 구분된다
const findAddress = () =>
  new Promise((done) => {
    const socket = createSocket("udp4");
    const finish = (address) => {
      socket.close();
      done(address);
    };
    socket.once("error", () => finish(null));
    socket.connect(53, "8.8.8.8", () => finish(socket.address().address));
  });
let address = { at: 0, value: null };
export const lanAddress = () => {
  if (Date.now() - address.at > 30_000) address = { at: Date.now(), value: findAddress().catch(() => null) };
  return address.value;
};

const snapshot = () =>
  os.cpus().reduce(
    (a, { times }) => {
      const total = Object.values(times).reduce((x, y) => x + y, 0);
      return { idle: a.idle + times.idle, total: a.total + total };
    },
    { idle: 0, total: 0 },
  );

let last = snapshot();
let cpu = 0;
setInterval(() => {
  const now = snapshot();
  const total = now.total - last.total;
  if (total > 0) cpu = Math.round((1 - (now.idle - last.idle) / total) * 1000) / 10;
  last = now;
}, 2000).unref();

export const systemUsage = async (paths) => {
  const roots = [...new Set(paths.map((p) => parse(resolve(p)).root.toUpperCase()))];
  const disks = await Promise.all(
    roots.map(async (root) => {
      try {
        const s = await statfs(root);
        return { name: root.replace(/(?<=:)\\$/, ""), free: s.bavail * s.bsize, total: s.blocks * s.bsize };
      } catch {
        return null;
      }
    }),
  );
  return { cpu, memory: { used: os.totalmem() - os.freemem(), total: os.totalmem() }, disks: disks.filter(Boolean) };
};
