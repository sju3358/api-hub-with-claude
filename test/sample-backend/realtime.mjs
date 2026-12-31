// 실시간 테스트용 가상 백엔드. socket.io는 허브의 개발 의존성을 쓴다
import { createServer } from "node:http";
import { createRequire } from "node:module";

if (process.env.MOCK_MODE !== "true" || process.env.DB_URL !== "blocked") throw new Error("mockEnv가 전달되지 않음");
const { Server } = createRequire(process.env.HUB_PACKAGE)("socket.io");
const http = createServer((req, res) => {
  if (req.url.startsWith("/api/v1/stream")) {
    res.writeHead(200, { "Content-Type": "text/event-stream", "X-Mock-Mode": "true" });
    const timer = setInterval(() => res.write('event: status\ndata: {"id":1}\n\n'), 200);
    return req.on("close", () => clearInterval(timer));
  }
  res.writeHead(200, { "X-Mock-Mode": "true" });
  return res.end();
}).listen(Number(process.env.PORT));
// CORS를 열지 않은 서버도 허브를 거치면 테스트할 수 있어야 한다
const io = new Server(process.env.SOCKET_PORT ? Number(process.env.SOCKET_PORT) : http);
io.on("connection", (s) => {
  s.emit("sample:changed", { id: 1, token: s.handshake.auth.token ?? null, origin: s.handshake.headers.origin ?? null });
  s.on("sample:watch", (id, reply) => reply(id === 1));
});
