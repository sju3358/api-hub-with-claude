// 게시된 명세 저장과 API별 변경 계산
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lintSpec } from "../vendor/harness/check-openapi.mjs";
import { operations, resolveRef, socketEvents } from "../vendor/harness/lib/openapi.mjs";

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const MAX_DIFF = 50;
// 순서에 의미가 없는 배열
const UNORDERED = new Set(["required", "enum", "tags"]);
const byText = (a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);

// $ref를 풀고 키를 정렬해, 표기만 다른 명세가 같은 값이 되게 한다. 공통 스키마가 바뀌면 쓰는 API도 달라진다
const canonical = (spec, node, refs = []) => {
  if (Array.isArray(node)) return node.map((v) => canonical(spec, v, refs));
  if (!isObject(node)) return node;
  if (typeof node.$ref === "string") {
    if (refs.includes(node.$ref)) return { $recursive: node.$ref };
    const { $ref, ...rest } = node;
    const target = resolveRef(spec, { $ref });
    return canonical(spec, isObject(target) ? { ...target, ...rest } : (target ?? null), [...refs, $ref]);
  }
  const out = {};
  for (const key of Object.keys(node).sort()) {
    const v = canonical(spec, node[key], refs);
    out[key] = UNORDERED.has(key) && Array.isArray(v) ? [...v].sort(byText) : v;
  }
  return out;
};

const describe = (spec) =>
  new Map([
    ...operations(spec).map(({ id, method, path, op, params, status }) => {
      const { "x-changed-at": changedAt, parameters: _, security = spec.security, ...rest } = op;
      const content = canonical(spec, { ...rest, security, method, path });
      content.parameters = Object.fromEntries(params.map((p) => [`${p.in}.${p.name}`, canonical(spec, p)]).sort(byText));
      return [id, { method, path, summary: op.summary, tags: op.tags, status, initialChangedAt: changedAt, content }];
    }),
    // 연결 방법이 바뀌면 모든 이벤트에 영향이 있으므로 이벤트마다 함께 비교
    ...socketEvents(spec).map((event) => {
      const { "x-changed-at": changedAt, ...rest } = event;
      const { events: _, ...connection } = spec["x-socket-io"];
      return [event.id, { method: "Socket.IO", path: event.name, summary: event.summary, status: event["x-api-status"], initialChangedAt: changedAt, content: canonical(spec, { ...rest, connection }) }];
    }),
  ]);

const flatten = (value, at = "", out = new Map()) => {
  if (value !== null && typeof value === "object" && Object.keys(value).length) {
    for (const [k, v] of Object.entries(value)) flatten(v, at ? `${at}.${k}` : k, out);
  } else out.set(at, JSON.stringify(value));
  return out;
};

const compare = (before, after) => {
  const a = flatten(before);
  const b = flatten(after);
  const items = [];
  for (const [k, v] of b) {
    if (!a.has(k)) items.push({ kind: "added", at: k, after: v });
    else if (a.get(k) !== v) items.push({ kind: "changed", at: k, before: a.get(k), after: v });
  }
  for (const [k, v] of a) if (!b.has(k)) items.push({ kind: "removed", at: k, before: v });
  return items;
};

const writeJson = (file, value) => {
  writeFileSync(`${file}.tmp`, JSON.stringify(value));
  renameSync(`${file}.tmp`, file);
};

export const createSpecStore = (dataDir) => {
  const fileOf = (id) => join(dataDir, id, "current.json");
  const cache = new Map();

  // 게시는 다른 프로세스(publish.mjs)가 하므로 파일이 바뀌면 다시 읽는다
  const get = (id) => {
    const info = statSync(fileOf(id), { throwIfNoEntry: false });
    if (!info) return null;
    const key = `${info.mtimeMs}:${info.size}:${info.ino}`;
    if (cache.get(id)?.key !== key) cache.set(id, { key, value: JSON.parse(readFileSync(fileOf(id), "utf8")) });
    return cache.get(id).value;
  };

  const publish = (id, input, now = new Date()) => {
    const { stage, openapi, readme = "", branch = "", commit = "" } = input ?? {};
    const problems = [];
    if (!["designed", "implemented"].includes(stage)) problems.push("stage는 designed 또는 implemented여야 함");
    if (!isObject(openapi)) problems.push("openapi 객체가 없음");
    if ([readme, branch, commit].some((v) => typeof v !== "string")) problems.push("readme, branch, commit은 문자열이어야 함");
    if (!problems.length) {
      try {
        problems.push(...lintSpec(openapi, JSON.stringify(openapi), readme).problems);
      } catch (e) {
        problems.push(`명세 구조를 읽을 수 없음: ${e.message}`);
      }
    }
    if (problems.length) return { problems };

    const prev = get(id);
    const before = prev ? describe(prev.openapi) : new Map();
    const after = describe(openapi);
    const at = now.toISOString();
    const apis = {};
    const changed = [];
    for (const [apiId, cur] of after) {
      const old = before.get(apiId);
      const diff = old ? compare(old.content, cur.content) : [];
      const { content, initialChangedAt, ...info } = cur;
      if (old && !diff.length) {
        apis[apiId] = { ...prev.apis[apiId], ...info };
        continue;
      }
      const kind = !old ? "added" : cur.status === "폐기" && old.status !== "폐기" ? "removed" : "changed";
      const changedAt = !prev && /^\d{4}-\d{2}-\d{2}$/.test(initialChangedAt ?? "") ? initialChangedAt : at;
      apis[apiId] = { ...info, changedAt, kind, diff: diff.slice(0, MAX_DIFF), diffTotal: diff.length };
      changed.push({ id: apiId, kind });
    }
    // 명세에서 아예 지워진 API도 언제 없어졌는지 남긴다
    const removed = { ...prev?.removed };
    for (const [apiId, old] of before) {
      if (after.has(apiId)) continue;
      removed[apiId] = { method: old.method, path: old.path, summary: old.summary, changedAt: at };
      changed.push({ id: apiId, kind: "removed" });
    }
    for (const apiId of after.keys()) delete removed[apiId];

    const record = { stage, branch, commit, publishedAt: at, version: openapi.info.version, openapi, readme, apis, removed };
    const history = join(dataDir, id, "history");
    mkdirSync(history, { recursive: true });
    writeJson(join(history, `${at.replace(/[:.]/g, "-")}.json`), { ...record, changed });
    writeJson(fileOf(id), record);
    return { changed };
  };

  // 작업 폴더의 명세가 게시본과 다른지. 파일이 없거나 읽을 수 없으면 null
  const isStale = (id, specFile, readmeFile) => {
    const cur = get(id);
    try {
      const spec = JSON.parse(readFileSync(specFile, "utf8").replace(/^\uFEFF/, ""));
      if (!cur) return true;
      const readme = existsSync(readmeFile) ? readFileSync(readmeFile, "utf8") : "";
      return JSON.stringify(canonical(spec, spec)) !== JSON.stringify(canonical(cur.openapi, cur.openapi)) || readme.replace(/\r\n/g, "\n") !== cur.readme.replace(/\r\n/g, "\n");
    } catch {
      return null;
    }
  };

  return { get, publish, isStale };
};
