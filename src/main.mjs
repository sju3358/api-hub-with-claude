import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { closeHelper } from "./procs.mjs";
import { createHub } from "./server.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.HUB_PORT ?? 8000);
const host = process.env.HUB_HOST ?? "0.0.0.0";
const server = createHub({
  port,
  registryFile: process.env.HUB_PROJECTS ?? join(root, "projects.local.json"),
  dataDir: process.env.HUB_DATA ?? join(root, "data"),
});

// 공유한 주소가 바뀌면 안 되므로 포트가 사용 중이면 다른 포트를 쓰지 않고 종료
server.on("error", (e) => {
  console.error(e.code === "EADDRINUSE" ? `포트 ${port}가 이미 사용 중이라 허브를 시작할 수 없습니다.` : e);
  process.exit(1);
});
server.listen(port, host, () => console.log(`API 허브 시작: http://localhost:${port}`));

// 허브를 끄면 허브가 켠 서버도 함께 끈다
let closing = false;
for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"]) {
  process.on(signal, async () => {
    if (closing) return;
    closing = true;
    console.log("허브를 종료합니다. 켜져 있는 서버를 끕니다.");
    await server.servers.stopAll();
    closeHelper();
    process.exit(0);
  });
}
