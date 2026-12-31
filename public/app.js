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
  c.overview.update(p);
  return c.node;
};

async function refresh() {
  try {
    const data = await getJson("/api/projects");
    showNotice(data.errors);
    const nodes = data.projects.map(renderCard);
    const shown = [...$("projects").children];
    if (nodes.length !== shown.length || nodes.some((n, i) => n !== shown[i])) $("projects").replaceChildren(...nodes);
    $("empty").hidden = data.projects.length > 0;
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
