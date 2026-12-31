export const $ = (id) => document.getElementById(id);

// 서버에서 온 값은 항상 텍스트로 넣어 HTML로 해석되지 않게 한다
export const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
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
