// 허브 테스트용 가상 백엔드. 하네스의 Mock 모드 규약을 따른다
import { createServer } from "node:http";

const mock = process.env.MOCK_MODE === "true";
const port = Number(process.env.SERVER_PORT ?? 8080);
const socketPort = Number(process.env.SOCKET_PORT ?? 0);
if (process.env.FAIL_START) {
  console.error("시작 실패 예시 password=hunter2");
  process.exit(3);
}

const json = (res, status, body) => {
  res.writeHead(status, { "Content-Type": "application/json", ...(mock || process.env.LIE ? { "X-Mock-Mode": "true" } : {}) });
  res.end(JSON.stringify(body));
};
const error = (res, status, code) => json(res, status, { success: false, data: null, error: { code, message: "샘플 에러" } });

createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://sample");
  if (mock && req.headers["x-mock-status"]) return error(res, Number(req.headers["x-mock-status"]), "MOCK_ERROR");
  if (pathname === "/env") return json(res, 200, { mock, names: Object.keys(process.env), url: process.env.SAMPLE_URL ?? null });
  if (pathname === "/moved") {
    res.writeHead(302, { Location: "/env" });
    return res.end();
  }
  if (pathname === "/events") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "X-Mock-Mode": String(mock) });
    const timer = setInterval(() => res.write("data: tick\n\n"), 100);
    return req.on("close", () => clearInterval(timer));
  }
  if (pathname === "/echo") {
    let body = "";
    for await (const c of req) body += c;
    return json(res, 200, { method: req.method, body, origin: req.headers.origin ?? null });
  }
  const m = /^\/api\/v1\/samples\/(\d+)$/.exec(pathname);
  return m ? json(res, 200, { success: true, data: { id: Number(m[1]), name: mock ? "Mock 샘플" : "실제 샘플" }, error: null }) : error(res, 404, "NOT_FOUND");
}).listen(port, "0.0.0.0", () => console.log(`샘플 서버 시작 ${port}`));
if (socketPort) createServer((req, res) => res.end()).listen(socketPort, "0.0.0.0");
