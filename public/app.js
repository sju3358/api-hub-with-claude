import { $, STAGES, el, formatDate, getJson, gitText, isRecent, poll, showNotice } from "./common.js";

const gb = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)}GB`;

const card = (p) =>
  el("li", { class: "project" },
    el("h2", {}, el("a", { href: `/projects/${p.id}` }, p.name)),
    el("dl", { class: "facts" },
      el("dt", {}, "현재 브랜치"),
      el("dd", {}, gitText(p.git)),
      el("dt", {}, "최근 커밋"),
      el("dd", {}, p.git?.commit ? `${p.git.commit} ${p.git.subject} (${formatDate(p.git.committedAt)})` : "-"),
      el("dt", {}, "API 명세"),
      el("dd", {}, p.spec ? [`v${p.spec.version}, API ${p.spec.apiCount}개 `, el("span", { class: `tag ${p.spec.stage}` }, STAGES[p.spec.stage])] : el("span", { class: "muted" }, "명세 없음")),
      el("dt", {}, "마지막 변경"),
      el("dd", {}, p.spec ? [formatDate(p.spec.lastChangedAt), isRecent(p.spec.lastChangedAt) ? el("span", { class: "tag recent" }, "최근 변경") : null] : "-"),
    ),
    p.stale ? el("p", { class: "muted" }, "작업 폴더에 게시 안 된 명세 변경이 있습니다.") : null,
  );

let last = "";
poll(async () => {
  try {
    const data = await getJson("/api/projects");
    showNotice(data.errors);
    // 바뀐 것이 없으면 다시 그리지 않아 선택과 초점을 유지한다
    const text = JSON.stringify(data.projects);
    if (text === last) return;
    last = text;
    $("projects").replaceChildren(...data.projects.map(card));
    $("empty").hidden = data.projects.length > 0;
  } catch {
    showNotice(["허브에 연결할 수 없습니다. 잠시 뒤 다시 시도합니다."]);
  }
}, 8000);

poll(async () => {
  try {
    const { cpu, memory, disks } = await getJson("/api/system");
    const items = [["CPU", `${cpu}%`], ["메모리", `${gb(memory.used)} / ${gb(memory.total)}`], ...disks.map((d) => [`${d.name} 여유`, gb(d.free)])];
    $("system").replaceChildren(...items.map(([k, v]) => el("div", {}, el("dt", {}, k), el("dd", {}, v))));
  } catch {
    $("system").replaceChildren();
  }
}, 4000);
