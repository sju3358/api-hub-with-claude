export const $ = (id) => document.getElementById(id);

// 서버에서 온 값은 항상 텍스트로 넣어 HTML로 해석되지 않게 한다
export const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  node.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return node;
};

export const getJson = async (url) => {
  const res = await fetch(url);
  const body = await res.json();
  if (!res.ok) throw new Error(body.message);
  return body;
};

export const showNotice = (messages) => {
  $("notice").hidden = !messages.length;
  $("notice").replaceChildren(...messages.map((m) => el("p", {}, m)));
};

export const formatDate = (value) => {
  if (!value) return "-";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const d = new Date(value);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

export const KINDS = { added: "추가", changed: "변경", removed: "폐기" };

// http 주소로 연 화면에서는 브라우저가 clipboard API를 막으므로 예전 방식으로 복사한다
export const copyButton = (text) => {
  const b = el("button", { type: "button", class: "btn copy", "aria-label": `${text} 복사` }, "복사");
  b.addEventListener("click", () => {
    const area = el("textarea", { readonly: true, class: "offscreen" });
    area.value = text;
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    b.focus();
    b.textContent = ok ? "복사됨" : "복사 실패";
    setTimeout(() => { b.textContent = "복사"; }, 1500);
  });
  return b;
};

export const isRecent = (value) => Date.now() - new Date(value).getTime() < 7 * 24 * 60 * 60 * 1000;

export const STAGES = { designed: "설계됨", implemented: "구현됨" };

export const gitText = (git) => {
  if (!git) return [el("span", { class: "muted" }, "Git 정보를 읽을 수 없음")];
  return [
    el("strong", { class: "branch" }, git.branch ?? `분리된 HEAD (${git.commit})`),
    git.dirty ? el("span", { class: "tag warn" }, `커밋 안 됨 ${git.dirty}개`) : null,
  ];
};

// 화면을 보고 있을 때만 주기적으로 실행
export const poll = (fn, ms) => {
  const run = async () => {
    if (!document.hidden) await fn();
    setTimeout(run, ms);
  };
  run();
};

export const postJson = async (url, body = {}) => {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await res.json();
  if (!res.ok) throw new Error(result.message);
  return result;
};

// 스키마를 화면에 보여줄 필드 목록으로 펼친다
const resolve = (spec, node) => {
  let cur = node;
  for (let i = 0; typeof cur?.$ref === "string" && i < 20; i += 1) {
    cur = cur.$ref.slice(2).split("/").reduce((o, k) => o?.[k.replace(/~1/g, "/").replace(/~0/g, "~")], spec);
  }
  return cur ?? {};
};

const parts = (s) => [...(s.allOf ?? []), ...(s.oneOf ?? []), ...(s.anyOf ?? [])];

const typeText = (spec, node, depth = 0) => {
  const s = resolve(spec, node);
  if (depth > 5) return "";
  const types = [s.type ?? []].flat().map((t) => (t === "array" ? `${typeText(spec, s.items, depth + 1)}[]` : t));
  if (!types.length) types.push(...parts(s).map((p) => typeText(spec, p, depth + 1)));
  const values = s.const !== undefined ? [s.const] : s.enum;
  const text = [...new Set(types)].filter(Boolean).join(" | ");
  return `${text}${s.format ? ` (${s.format})` : ""}${values ? ` ${values.map((v) => JSON.stringify(v)).join(", ")}` : ""}`.trim();
};

// 자기 자신을 참조하는 스키마는 한 번만 펼친다
const fields = (spec, node, prefix, seen) => {
  const s = resolve(spec, node);
  if (seen.includes(s)) return [];
  const next = [...seen, s];
  return [
    ...Object.entries(s.properties ?? {}).flatMap(([key, prop]) => {
      const name = prefix ? `${prefix}.${key}` : key;
      return [
        { name, type: typeText(spec, prop), required: (s.required ?? []).includes(key), description: prop.description ?? resolve(spec, prop).description ?? "" },
        ...fields(spec, prop, name, next),
      ];
    }),
    ...(s.items ? fields(spec, s.items, `${prefix}[]`, next) : []),
    ...parts(s).flatMap((p) => fields(spec, p, prefix, next)),
  ];
};

export const fieldRows = (spec, schema) => {
  const rows = fields(spec, schema, "", []);
  return rows.length ? rows : [{ name: "(값)", type: typeText(spec, schema), required: true, description: resolve(spec, schema).description ?? "" }];
};
