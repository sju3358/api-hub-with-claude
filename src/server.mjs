import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { isIP } from "node:net";
import os from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import MarkdownIt from "markdown-it";
import { gitInfo } from "./git.mjs";
import { forward, forwardSocket } from "./proxy.mjs";
import { createRegistry } from "./registry.mjs";
import { createServers } from "./servers.mjs";
import { createSpecStore } from "./specs.mjs";
import { lanAddress, systemUsage } from "./system.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const swaggerDir = dirname(createRequire(import.meta.url).resolve("swagger-ui-dist/package.json"));
const socketDir = join(dirname(createRequire(import.meta.url).resolve("socket.io-client/package.json")), "dist");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const STATIC = {
  "/": [root, "public/index.html"],
  "/app.js": [root, "public/app.js"],
  "/common.js": [root, "public/common.js"],
  "/project.js": [root, "public/project.js"],
  "/control.js": [root, "public/control.js"],
  "/realtime.js": [root, "public/realtime.js"],
  "/socket.io.min.js": [socketDir, "socket.io.min.js"],
  "/style.css": [root, "public/style.css"],
  "/swagger/swagger-ui.css": [swaggerDir, "swagger-ui.css"],
  "/swagger/swagger-ui-bundle.js": [swaggerDir, "swagger-ui-bundle.js"],
};
// 게시된 문서에 스크립트가 섞여 있어도 실행되지 않게 함
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const hostName = (host = "") => host.replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();

// 외부 도메인을 이 PC로 돌려 접근하는 공격(DNS rebinding)을 막기 위해 IP와 이 PC의 이름만 허용
const allowedHost = (host) => {
  const name = hostName(host);
  return name === "localhost" || isIP(name) !== 0 || name === os.hostname().toLowerCase();
};

// 다른 웹사이트가 사용자의 브라우저로 켜기/끄기나 API를 호출하지 못하게 함
const checkOrigin = (req) => {
  const { origin, host } = req.headers;
  if (origin !== undefined && origin !== `http://${host}`) throw new HttpError(403, "다른 사이트에서 보낸 요청은 받지 않습니다");
};

const readJson = async (req) => {
  if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) throw new HttpError(415, "JSON 요청만 받습니다");
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 4096) throw new HttpError(413, "요청이 너무 큽니다");
  }
  try {
    return JSON.parse(text) ?? {};
  } catch {
    throw new HttpError(400, "JSON이 아닙니다");
  }
};

const ipOf = (req) => (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");

export const createHub = ({ registryFile, dataDir, port, ...options }) => {
  const registry = createRegistry(registryFile, port);
  const servers = createServers({ registry, dataDir, ...options });
  const store = createSpecStore(dataDir);
  const markdown = new MarkdownIt({ html: false, linkify: false });

  const findProject = (id) => {
    const project = registry().projects.get(id);
    if (!project) throw new HttpError(404, `등록되지 않은 프로젝트입니다: ${id}`);
    return project;
  };

  // 허브 PC에서 localhost로 열어도 다른 사람에게 그대로 전달할 수 있는 주소를 보여준다
  const hostOf = async (req) => {
    const name = hostName(req.headers.host);
    const local = isIP(name) === 0 || name === "::1" || name.startsWith("127.");
    return local ? (await lanAddress()) ?? name : name.includes(":") ? `[${name}]` : name;
  };
  const serverAddress = async (req, p) => {
    const port = servers.portOf(p);
    return port ? `http://${await hostOf(req)}:${port}` : null;
  };

  const summary = async (p, req) => {
    const spec = store.get(p.id);
    const apis = Object.values(spec?.apis ?? {});
    const changes = [...Object.entries(spec?.apis ?? {}), ...Object.entries(spec?.removed ?? {}).map(([id, v]) => [id, { ...v, kind: "removed" }])]
      .map(([id, { kind, method, path, summary: title, changedAt }]) => ({ id, kind, method, path, summary: title, changedAt }))
      .sort((a, b) => new Date(b.changedAt) - new Date(a.changedAt) || a.id.localeCompare(b.id));
    const hubPort = /:(\d+)$/.exec(req.headers.host)?.[1] ?? "80";
    const git = await gitInfo(p.path);
    return {
      id: p.id,
      name: p.name,
      git,
      server: await servers.view(p, git),
      links: { spec: spec && `http://${await hostOf(req)}:${hubPort}/specs/${p.id}/openapi.json`, server: await serverAddress(req, p) },
      stale: store.isStale(p.id, p.specFile, p.readmeFile),
      spec: spec && {
        version: spec.version,
        stage: spec.stage,
        publishedAt: spec.publishedAt,
        branch: spec.branch,
        commit: spec.commit,
        changes: changes.slice(0, 5),
        changeCount: changes.length,
        apiCount: apis.filter((a) => a.method !== "Socket.IO").length,
        eventCount: apis.filter((a) => a.method === "Socket.IO").length,
        lastChangedAt: apis.map((a) => a.changedAt).sort((a, b) => new Date(a) - new Date(b)).at(-1) ?? null,
      },
    };
  };

  const routes = [
    ["GET", /^\/api\/projects$/, async (req) => {
      const { projects, errors } = registry();
      return { errors, projects: await Promise.all([...projects.values()].map((p) => summary(p, req))) };
    }],
    ["GET", /^\/api\/projects\/([^/]+)$/, async (req, id) => {
      const project = findProject(id);
      const spec = store.get(id);
      return { ...(await summary(project, req)), apis: spec?.apis ?? {}, removed: spec?.removed ?? {}, readmeHtml: spec ? markdown.render(spec.readme) : "" };
    }],
    ["GET", /^\/specs\/([^/]+)\/openapi\.json$/, async (req, id) => {
      const project = findProject(id);
      const spec = store.get(id);
      if (!spec) throw new HttpError(404, "게시된 명세가 없습니다");
      // 명세만 받아도 바로 호출할 수 있게 localhost 대신 허브에서 켠 서버의 주소를 넣는다
      const address = await serverAddress(req, project);
      if (!address) return spec.openapi;
      const original = spec.openapi.servers?.[0]?.url ?? "/";
      const base = URL.canParse(original, address) ? new URL(original, address).pathname.replace(/\/$/, "") : "";
      return { ...spec.openapi, servers: [{ url: address + base, description: "API 허브에서 켠 서버" }] };
    }],
    ["POST", /^\/api\/projects\/([^/]+)\/(start|stop|restart)$/, async (req, id, action) => {
      const project = findProject(id);
      const body = await readJson(req);
      // 경로와 명령은 받지 않는다. 모드와 임시 포트 여부만 쓴다
      if (action === "start") servers.start(id, { mode: body.mode, temporary: body.temporary === true }, ipOf(req));
      else if (action === "stop") await servers.stop(id, ipOf(req));
      else await servers.restart(id, ipOf(req));
      return servers.view(project, await gitInfo(project.path));
    }],
    ["GET", /^\/api\/projects\/([^/]+)\/logs$/, async (req, id) => {
      findProject(id);
      return { lines: servers.logs(id) };
    }],
    ["GET", /^\/api\/system$/, () => systemUsage([root, ...[...registry().projects.values()].map((p) => p.path)])],
  ];

  const handle = async (req, res) => {
    const { pathname } = new URL(req.url, "http://hub");
    if (!allowedHost(req.headers.host)) throw new HttpError(403, "허용되지 않은 주소입니다. IP 주소로 접속하세요");
    if (req.method !== "GET" && req.method !== "HEAD") checkOrigin(req);
    const proxied = /^\/proxy\/([a-z0-9-]+)(\/.*)$/.exec(req.url);
    if (proxied) {
      const [, id, path] = proxied;
      checkOrigin(req);
      findProject(id);
      const target = servers.httpPort(id);
      if (!target) throw new HttpError(409, "서버가 꺼져 있어 보내지 않았습니다. 먼저 서버를 켜세요");
      return forward(req, res, target, path, `/proxy/${id}`).catch(() => {
        throw new HttpError(502, "서버가 응답하지 않습니다. 로그를 확인하세요");
      });
    }
    const file = STATIC[pathname] ?? (/^\/projects\/[a-z0-9-]+$/.test(pathname) ? [root, "public/project.html"] : null);
    if (file && req.method === "GET") {
      const path = join(...file);
      res.writeHead(200, { "Content-Type": `${TYPES[extname(path)]}; charset=utf-8`, "Cache-Control": "no-cache" });
      return res.end(await readFile(path));
    }
    const matched = routes.filter(([, re]) => re.test(pathname));
    if (!matched.length) throw new HttpError(404, "없는 주소입니다");
    const route = matched.find(([method]) => method === req.method);
    if (!route) throw new HttpError(405, "지원하지 않는 메서드입니다");
    const body = await route[2](req, ...route[1].exec(pathname).slice(1));
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  };

  const server = createServer((req, res) => {
    res.setHeader("Content-Security-Policy", CSP);
    res.setHeader("X-Content-Type-Options", "nosniff");
    handle(req, res).catch((e) => {
      const status = e.status ?? 500;
      if (status === 500) console.error(e);
      if (res.headersSent) return res.destroy();
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ message: status === 500 ? "허브 내부 오류입니다" : e.message }));
    });
  });
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    try {
      if (!allowedHost(req.headers.host)) throw new HttpError(403, "Forbidden");
      checkOrigin(req);
      const [, id, path] = /^\/socket\/([a-z0-9-]+)(\/.*)$/.exec(req.url) ?? [];
      if (!id) throw new HttpError(404, "Not Found");
      findProject(id);
      const target = servers.socketPort(id);
      if (!target) throw new HttpError(409, "Conflict");
      forwardSocket(req, socket, head, target, path);
    } catch (e) {
      socket.end(`HTTP/1.1 ${e.status ?? 500} Error\r\nConnection: close\r\n\r\n`);
    }
  });
  return Object.assign(server, { servers });
};
