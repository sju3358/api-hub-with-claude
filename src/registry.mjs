// 프로젝트 등록 정보(projects.local.json). 파일을 고치면 다시 시작하지 않아도 반영
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

export const PROJECT_ID = /^[a-z0-9][a-z0-9-]{0,49}$/;

export const createRegistry = (file) => {
  let mtime = -1;
  let state = { projects: new Map(), errors: [] };

  const load = () => {
    let current;
    try {
      current = statSync(file).mtimeMs;
    } catch {
      mtime = -1;
      return { projects: new Map(), errors: ["projects.local.json이 없습니다. projects.example.json을 복사해 만드세요."] };
    }
    if (current === mtime) return state;
    mtime = current;
    const projects = new Map();
    const errors = [];
    let entries;
    try {
      entries = JSON.parse(readFileSync(file, "utf8")).projects;
      if (!Array.isArray(entries)) throw new Error("projects 배열이 없음");
    } catch (e) {
      return { projects, errors: [`projects.local.json을 읽을 수 없습니다: ${e.message}`] };
    }
    entries.forEach((p, i) => {
      const at = `${i + 1}번째 프로젝트`;
      if (!PROJECT_ID.test(p?.id ?? "")) errors.push(`${at}: id는 영문 소문자, 숫자, -만 쓸 수 있습니다.`);
      else if (projects.has(p.id)) errors.push(`${at}: id "${p.id}"가 중복됩니다.`);
      else if (typeof p.path !== "string" || !isAbsolute(p.path)) errors.push(`${p.id}: path는 절대 경로여야 합니다.`);
      else {
        const specFile = resolve(p.path, p.specPath ?? "docs/api/openapi.json");
        const rel = relative(p.path, specFile);
        if (rel.startsWith("..") || isAbsolute(rel)) errors.push(`${p.id}: specPath는 프로젝트 폴더 안이어야 합니다.`);
        else projects.set(p.id, { id: p.id, name: String(p.name ?? p.id), path: p.path, specFile, readmeFile: join(p.path, "docs/api/README.md") });
      }
    });
    return { projects, errors };
  };

  return () => {
    state = load();
    return state;
  };
};
