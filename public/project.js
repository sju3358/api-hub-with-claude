import { serverPanel } from "./control.js";
import { $, STAGES, el, formatDate, getJson, gitText, isRecent, poll, showNotice } from "./common.js";

const id = location.pathname.split("/").at(-1);
const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];
const KINDS = { added: "추가", changed: "변경", removed: "폐기" };
let publishedAt;
let running = false;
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

// Swagger UI의 Try it out은 끝나지 않는 응답을 보여주지 못하므로, SSE API에는 연결 테스트를 대신 넣는다
const ssePlugin = (testers) => ({ React }) => ({
  wrapComponents: {
    operation: (Original) => (props) => {
      const { operation } = props;
      const isStream = testers.has(`${operation.get("method")} ${operation.get("path")}`);
      return React.createElement(Original, isStream ? { ...props, operation: operation.set("allowTryItOut", false) } : props);
    },
    responses: (Original) => (props) => {
      const tester = testers.get(`${props.method} ${props.path}`);
      if (!tester) return React.createElement(Original, props);
      return React.createElement("div", null,
        React.createElement("div", { className: "sse-test", ref: (node) => node?.append(tester) }),
        React.createElement(Original, props));
    },
  },
});

// 실시간 화면은 SSE나 Socket.IO가 있는 프로젝트에서만 불러온다
const renderRealtime = async (spec, base) => {
  const streams = METHODS.flatMap((m) => Object.entries(spec.paths ?? {}).filter(([, item]) => Object.values(item[m]?.responses ?? {}).some((r) => r.content?.["text/event-stream"])).map(([path, item]) => ({ path, method: m, op: item[m] })));
  if (!streams.length && !spec["x-socket-io"]) return [];
  $("tabs").querySelector('[data-tab="socket"]').hidden = false;
  try {
    const { realtimePanel, streamTester } = await import("./realtime.js");
    $("socket").replaceChildren(...realtimePanel({ id, spec, streams, base: `/proxy/${id}${base}`, isRunning: () => running }));
    return [ssePlugin(new Map(streams.map((s) => [`${s.method} ${s.path}`, streamTester(s, `/proxy/${id}${base}`, () => running)])))];
  } catch (e) {
    console.error(e);
    $("socket").textContent = "실시간 화면을 불러오지 못했습니다. 허브 서비스를 재시작한 뒤 새로고침하세요.";
    return [];
  }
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

const renderSpec = async (p) => {
  const url = `${location.origin}/specs/${id}/openapi.json`;
  $("spec-url").href = $("spec-url").textContent = url;
  const spec = await getJson(url);
  // 호출 주소는 명세의 값 대신 허브가 정한다. 허브가 실행 중인 서버의 현재 포트로 전달한다
  const base = new URL(spec.servers?.[0]?.url ?? "/", location.origin).pathname.replace(/\/$/, "");
  spec.servers = [{ url: `/proxy/${id}${base}` }];
  const plugins = await renderRealtime(spec, base);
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
    plugins,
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
  running = state === "running";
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
