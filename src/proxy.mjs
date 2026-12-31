// API 테스트 요청을 실행 중인 프로젝트의 HTTP 포트로만 전달
import { request } from "node:http";
import { connect } from "node:net";

const HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade", "host"]);
const clean = (headers, drop = []) => Object.fromEntries(Object.entries(headers).filter(([k]) => !HOP.has(k) && !drop.includes(k)));

// Socket.IO 테스트용 WebSocket 연결을 그대로 이어 준다
export const forwardSocket = (req, socket, head, port, path) => {
  const upstream = connect(port, "127.0.0.1", () => {
    const lines = [`GET ${path} HTTP/1.1`, `Host: 127.0.0.1:${port}`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (!["host", "origin", "referer"].includes(req.rawHeaders[i].toLowerCase())) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    }
    upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
    upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  for (const [from, to] of [[upstream, socket], [socket, upstream]]) {
    from.on("error", () => to.destroy());
    from.on("close", () => to.destroy());
  }
};

export const forward = (req, res, port, path, prefix) =>
  new Promise((done, fail) => {
    // 허브가 대신 보내는 요청이므로 브라우저의 출처 정보는 전달하지 않는다
    const headers = clean(req.headers, ["origin", "referer"]);
    if (req.headers["transfer-encoding"]) headers["transfer-encoding"] = "chunked";
    const upstream = request({ host: "127.0.0.1", port, method: req.method, path, headers, agent: false }, (from) => {
      const out = clean(from.headers, ["content-security-policy", "x-content-type-options"]);
      if (out.location) {
        const base = `http://127.0.0.1:${port}`;
        const to = URL.canParse(out.location, base + path) ? new URL(out.location, base + path) : null;
        if (to?.origin === base) out.location = prefix + to.pathname + to.search;
      }
      // 허브와 같은 주소로 나가므로 응답 안의 HTML이 허브 화면 권한으로 실행되지 않게 한다
      res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
      res.writeHead(from.statusCode, out);
      from.pipe(res);
      from.on("error", () => res.destroy());
      from.on("end", done);
    });
    upstream.on("error", (e) => {
      if (res.headersSent) res.destroy();
      fail(e);
    });
    res.on("close", () => {
      upstream.destroy();
      done();
    });
    req.pipe(upstream);
  });
