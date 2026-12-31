import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { isIP } from "node:net";
import os from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import MarkdownIt from "markdown-it";
import { gitInfo } from "./git.mjs";
import { createRegistry } from "./registry.mjs";
import { createSpecStore } from "./specs.mjs";
import { systemUsage } from "./system.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const swaggerDir = dirname(createRequire(import.meta.url).resolve("swagger-ui-dist/package.json"));
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const STATIC = {
  "/": [root, "public/index.html"],
  "/app.js": [root, "public/app.js"],
  "/common.js": [root, "public/common.js"],
  "/project.js": [root, "public/project.js"],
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

export const createHub = ({ registryFile, dataDir }) => {
  const registry = createRegistry(registryFile);
  const store = createSpecStore(dataDir);
  const markdown = new MarkdownIt({ html: false, linkify: false });

  const findProject = (id) => {
    const project = registry().projects.get(id);
    if (!project) throw new HttpError(404, `등록되지 않은 프로젝트입니다: ${id}`);
    return project;
  };

  const summary = async (p) => {
    const spec = store.get(p.id);
    const apis = Object.values(spec?.apis ?? {});
    return {
      id: p.id,
      name: p.name,
      git: await gitInfo(p.path),
      stale: store.isStale(p.id, p.specFile, p.readmeFile),
      spec: spec && {
        version: spec.version,
        stage: spec.stage,
        publishedAt: spec.publishedAt,
        branch: spec.branch,
        commit: spec.commit,
        apiCount: apis.length,
        lastChangedAt: apis.map((a) => a.changedAt).sort((a, b) => new Date(a) - new Date(b)).at(-1) ?? null,
      },
    };
  };

  const routes = [
    ["GET", /^\/api\/projects$/, async () => {
      const { projects, errors } = registry();
      return { errors, projects: await Promise.all([...projects.values()].map(summary)) };
    }],
    ["GET", /^\/api\/projects\/([^/]+)$/, async (req, id) => {
      const project = findProject(id);
      const spec = store.get(id);
      return { ...(await summary(project)), apis: spec?.apis ?? {}, removed: spec?.removed ?? {}, readmeHtml: spec ? markdown.render(spec.readme) : "" };
    }],
    ["GET", /^\/specs\/([^/]+)\/openapi\.json$/, async (req, id) => {
      findProject(id);
      const spec = store.get(id);
      if (!spec) throw new HttpError(404, "게시된 명세가 없습니다");
      return spec.openapi;
    }],
    ["GET", /^\/api\/system$/, () => systemUsage([root, ...[...registry().projects.values()].map((p) => p.path)])],
  ];

  const handle = async (req, res) => {
    const { pathname } = new URL(req.url, "http://hub");
    if (!allowedHost(req.headers.host)) throw new HttpError(403, "허용되지 않은 주소입니다. IP 주소로 접속하세요");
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

  return createServer((req, res) => {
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
};
