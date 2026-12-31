import { $, STAGES, el, formatDate, getJson, gitText, isRecent, poll, showNotice } from "./common.js";

const id = location.pathname.split("/").at(-1);
const KINDS = { added: "추가", changed: "변경", removed: "폐기" };
let publishedAt;

const renderMeta = (p) => {
  const s = p.spec;
  $("meta").replaceChildren(
    el("dl", { class: "facts" },
      el("dt", {}, "현재 브랜치"), el("dd", {}, gitText(p.git)),
      s ? [
        el("dt", {}, "게시된 명세"),
        el("dd", {}, `v${s.version} `, el("span", { class: `tag ${s.stage}` }, STAGES[s.stage]), ` ${formatDate(s.publishedAt)} (${s.branch || "-"} ${s.commit})`),
      ] : null,
    ),
    p.stale ? el("p", { class: "muted" }, "작업 폴더에 게시 안 된 명세 변경이 있습니다.") : "",
  );
};

const diffItem = (d) =>
  el("li", {},
    el("span", { class: `tag ${d.kind}` }, { added: "추가", changed: "변경", removed: "삭제" }[d.kind]), " ",
    el("code", {}, d.at),
    d.kind === "changed" ? el("div", { class: "values" }, el("del", {}, d.before), " → ", el("ins", {}, d.after)) : null,
  );

const renderChanges = (p) => {
  const rows = [
    ...Object.entries(p.apis),
    ...Object.entries(p.removed).map(([k, v]) => [k, { ...v, kind: "removed", status: "명세에서 삭제됨" }]),
  ].sort(([a, x], [b, y]) => new Date(y.changedAt) - new Date(x.changedAt) || a.localeCompare(b));
  $("changes").replaceChildren(
    el("div", { class: "scroll" },
      el("table", {},
        el("thead", {}, el("tr", {}, ["마지막 변경", "종류", "API", "경로", "설명", "상태"].map((h) => el("th", { scope: "col" }, h)))),
        el("tbody", {}, rows.flatMap(([apiId, a]) => [
          el("tr", { class: isRecent(a.changedAt) ? "recent" : null },
            el("td", { class: "nowrap" }, formatDate(a.changedAt)),
            el("td", {}, el("span", { class: `tag ${a.kind}` }, KINDS[a.kind])),
            el("td", { class: "nowrap" }, apiId),
            el("td", {}, el("code", {}, `${a.method} ${a.path}`)),
            el("td", {}, a.summary ?? ""),
            el("td", { class: "nowrap" }, a.status ?? ""),
          ),
          a.diff?.length ? el("tr", { class: "diff" }, el("td", { colspan: 6 },
            el("details", {},
              el("summary", {}, `${apiId}에서 바뀐 항목 ${a.diffTotal}개`),
              el("ul", {}, a.diff.map(diffItem)),
              a.diffTotal > a.diff.length ? el("p", { class: "muted" }, `처음 ${a.diff.length}개만 표시합니다.`) : null,
            ))) : null,
        ]).filter(Boolean)),
      )),
  );
};

const selectTab = (name) => {
  for (const b of $("tabs").querySelectorAll("button")) {
    const on = b.dataset.tab === name;
    b.setAttribute("aria-selected", on);
    $(b.dataset.tab).hidden = !on;
  }
};
$("tabs").addEventListener("click", (e) => {
  const name = e.target.dataset.tab;
  if (name) history.replaceState(null, "", `#${name}`), selectTab(name);
});

const renderSpec = (p) => {
  // 서버 켜기/끄기가 생기기 전이라 Try it out은 숨긴다
  window.SwaggerUIBundle({
    url: `/specs/${id}/openapi.json`,
    dom_id: "#spec",
    supportedSubmitMethods: [],
    validatorUrl: null,
    docExpansion: "list",
    defaultModelsExpandDepth: 0,
    deepLinking: false,
    displayOperationId: true,
  });
  $("readme").innerHTML = p.readmeHtml; // 서버에서 HTML 태그를 막고 변환한 결과
  renderChanges(p);
};

const load = async () => {
  try {
    const p = await getJson(`/api/projects/${id}`);
    document.title = `${p.name} - API 허브`;
    $("name").textContent = p.name;
    renderMeta(p);
    if (!p.spec) return showNotice(["명세 없음. 하네스에서 API 명세를 게시하면 여기에 표시됩니다."]);
    if (publishedAt === undefined) {
      publishedAt = p.spec.publishedAt;
      showNotice([]);
      $("tabs").hidden = false;
      renderSpec(p);
      const tab = location.hash.slice(1);
      selectTab(["spec", "changes", "readme"].includes(tab) ? tab : "spec");
    } else showNotice(publishedAt === p.spec.publishedAt ? [] : ["새 명세가 게시되었습니다. 새로고침하면 볼 수 있습니다."]);
  } catch (e) {
    showNotice([e instanceof TypeError ? "허브에 연결할 수 없습니다. 잠시 뒤 다시 시도합니다." : e.message]);
  }
};
poll(load, 8000);
