import { serverPanel } from "./control.js";
import { $, STAGES, el, fieldRows, formatDate, getJson, gitText, isRecent, poll, showNotice } from "./common.js";

const id = location.pathname.split("/").at(-1);
const KINDS = { added: "추가", changed: "변경", removed: "폐기" };
let publishedAt;
const panel = serverPanel(id, () => load());
$("server").replaceChildren(panel.node);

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

const DIRECTIONS = { "server-to-client": "서버 → 클라이언트", "client-to-server": "클라이언트 → 서버" };

const payload = (spec, title, { schema, example, examples }) => {
  const samples = [...(example === undefined ? [] : [example]), ...Object.values(examples ?? {}).map((e) => e.value)].filter((v) => v !== undefined);
  return [
    el("h3", {}, title),
    el("div", { class: "scroll" }, el("table", {},
      el("thead", {}, el("tr", {}, ["필드", "타입", "필수", "설명"].map((h) => el("th", { scope: "col" }, h)))),
      el("tbody", {}, fieldRows(spec, schema).map((f) => el("tr", {},
        el("td", {}, el("code", {}, f.name)), el("td", {}, f.type), el("td", { class: "nowrap" }, f.required ? "필수" : "선택"), el("td", {}, f.description)))),
    )),
    el("h3", {}, "예시"),
    samples.map((v) => el("pre", {}, el("code", {}, JSON.stringify(v, null, 2)))),
  ];
};

const renderSocket = (spec) => {
  const io = spec["x-socket-io"];
  $("tabs").querySelector('[data-tab="socket"]').hidden = !io;
  if (!io) return;
  $("socket").replaceChildren(
    el("dl", { class: "facts" },
      el("dt", {}, "socket.io-client"), el("dd", {}, io.clientVersion),
      el("dt", {}, "path"), el("dd", {}, el("code", {}, io.path ?? "/socket.io")),
      el("dt", {}, "연결 방법"), el("dd", { class: "text" }, io.description),
    ),
    ...io.events.map((e) => el("details", { class: "event" },
      el("summary", {}, el("span", { class: "tag" }, DIRECTIONS[e.direction]), " ", el("code", {}, e.name), ` ${e.summary} `, el("span", { class: "muted" }, `${e.id} ${e["x-api-status"]}`)),
      e.namespace ? el("p", {}, "namespace: ", el("code", {}, e.namespace)) : null,
      el("p", { class: "text" }, e.description),
      payload(spec, "데이터", e),
      e.ack ? [el("p", { class: "text" }, `응답(ack): ${e.ack.description}`), payload(spec, "ack 데이터", e.ack)] : null,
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

const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

const renderSpec = async (p) => {
  const url = `${location.origin}/specs/${id}/openapi.json`;
  $("spec-url").href = $("spec-url").textContent = url;
  const spec = await getJson(url);
  // 호출 주소는 명세의 값 대신 허브가 정한다. 허브가 실행 중인 서버의 현재 포트로 전달한다
  const base = new URL(spec.servers?.[0]?.url ?? "/", location.origin).pathname.replace(/\/$/, "");
  spec.servers = [{ url: `/proxy/${id}${base}` }];
  renderSocket(spec);
  const statuses = new Set();
  for (const item of Object.values(spec.paths ?? {})) {
    delete item.servers;
    for (const m of METHODS) {
      if (!item[m]) continue;
      delete item[m].servers;
      for (const code of Object.keys(item[m].responses ?? {})) if (/^[45]\d\d$/.test(code)) statuses.add(code);
    }
  }
  $("mock-status").append(...[...statuses].sort().map((c) => el("option", { value: c }, `${c} 에러`)));
  window.SwaggerUIBundle({
    spec,
    dom_id: "#swagger",
    validatorUrl: null,
    docExpansion: "list",
    defaultModelsExpandDepth: 0,
    deepLinking: false,
    displayOperationId: true,
    displayRequestDuration: true,
    requestInterceptor: (req) => {
      const status = $("mock-status").value;
      if (status && !$("mock-error").hidden) req.headers["X-Mock-Status"] = status;
      return req;
    },
  });
  $("readme").innerHTML = p.readmeHtml; // 서버에서 HTML 태그를 막고 변환한 결과
  renderChanges(p);
};

const renderCall = ({ state, mode, ports, modes }) => {
  const running = state === "running";
  $("call").textContent = running
    ? `Try it out으로 보내면 실행 중인 서버(${mode === "mock" ? "Mock 모드" : "API 모드, 실제 DB"}, 포트 ${ports.http})가 응답합니다.`
    : "API를 테스트하려면 먼저 서버를 켜세요. 명세는 서버가 꺼져 있어도 볼 수 있습니다.";
  $("call").hidden = !running && !modes.length;
  $("mock-error").hidden = !(running && mode === "mock");
};

const load = async () => {
  try {
    const p = await getJson(`/api/projects/${id}`);
    document.title = `${p.name} - API 허브`;
    $("name").textContent = p.name;
    renderMeta(p);
    panel.update(p.server);
    renderCall(p.server);
    if (!p.spec) return showNotice(["명세 없음. 하네스에서 API 명세를 게시하면 여기에 표시됩니다."]);
    if (publishedAt === undefined) {
      publishedAt = p.spec.publishedAt;
      showNotice([]);
      $("tabs").hidden = false;
      await renderSpec(p);
      const tab = location.hash.slice(1);
      selectTab($("tabs").querySelector(`button:not([hidden])[data-tab="${CSS.escape(tab)}"]`) ? tab : "spec");
    } else showNotice(publishedAt === p.spec.publishedAt ? [] : ["새 명세가 게시되었습니다. 새로고침하면 볼 수 있습니다."]);
  } catch (e) {
    showNotice([e instanceof TypeError ? "허브에 연결할 수 없습니다. 잠시 뒤 다시 시도합니다." : e.message]);
  }
};
poll(load, 4000);
