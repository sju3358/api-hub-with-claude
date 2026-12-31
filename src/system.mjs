// PC 전체 CPU·메모리·디스크 사용량
import { statfs } from "node:fs/promises";
import os from "node:os";
import { parse, resolve } from "node:path";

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
