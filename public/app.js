import { projectOverview } from "./control.js";
import { $, el, getJson, poll, showNotice } from "./common.js";

const gb = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)}GB`;

const cards = new Map();

const renderCard = (p) => {
  if (!cards.has(p.id)) {
    const title = el("a", { href: `/projects/${p.id}` });
    const overview = projectOverview(p.id, refresh, { compact: true });
    cards.set(p.id, { node: el("li", { class: "project" }, el("h2", {}, title), overview.node), title, overview });
  }
  const c = cards.get(p.id);
  c.title.textContent = p.name;
  c.text = [p.name, p.id, ...Object.values(p.server.ports), ...Object.values(p.server.fixedPorts)].join(" ").toLowerCase();
  c.overview.update(p);
  return c.node;
};

// 띄어 쓴 검색어는 모두 들어 있는 프로젝트만 보여준다
const applySearch = () => {
  const words = $("search").value.toLowerCase().split(/\s+/).filter(Boolean);
  const all = [...cards.values()].filter((c) => c.node.isConnected);
  for (const c of all) c.node.hidden = !words.every((w) => c.text.includes(w));
  const found = all.filter((c) => !c.node.hidden).length;
  $("count").textContent = words.length ? `${all.length}개 중 ${found}개` : `${all.length}개`;
  $("empty").hidden = found > 0;
  $("empty").textContent = all.length ? "검색 결과가 없습니다." : "등록된 프로젝트가 없습니다.";
};
$("search").addEventListener("input", applySearch);

async function refresh() {
  try {
    const data = await getJson("/api/projects");
    showNotice(data.errors);
    const nodes = data.projects.map(renderCard);
    const shown = [...$("projects").children];
    if (nodes.length !== shown.length || nodes.some((n, i) => n !== shown[i])) $("projects").replaceChildren(...nodes);
    applySearch();
  } catch {
    showNotice(["허브에 연결할 수 없습니다. 잠시 뒤 다시 시도합니다."]);
  }
}
poll(refresh, 4000);

poll(async () => {
  try {
    const { cpu, memory, disks } = await getJson("/api/system");
    const items = [["CPU", `${cpu}%`], ["메모리", `${gb(memory.used)} / ${gb(memory.total)}`], ...disks.map((d) => [`${d.name} 여유`, gb(d.free)])];
    $("system").replaceChildren(...items.map(([k, v]) => el("div", {}, el("dt", {}, k), el("dd", {}, v))));
  } catch {
    $("system").replaceChildren();
  }
}, 4000);
