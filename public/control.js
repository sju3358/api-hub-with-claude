// 프로젝트 핵심 정보: 명세 원본, 서버 주소, 변경 이력, 실행 상태와 모드. 목록과 상세 화면이 함께 쓴다
import { KINDS, STAGES, copyButton, el, formatDate, getJson, gitText, isRecent, postJson } from "./common.js";

const STATES = { stopped: "꺼짐", building: "빌드 중", starting: "시작 중", running: "실행 중", stopping: "끄는 중", failed: "실패", conflict: "포트 사용 중" };
const MODES = { mock: "Mock 모드", api: "API 모드" };
const PORT_NAMES = { http: "HTTP", socket: "Socket.IO" };
const LOW_MEMORY = 4 * 1024 ** 3;

const button = (label, onclick, props = {}) => {
  const b = el("button", { type: "button", class: "btn", ...props }, label);
  b.addEventListener("click", onclick);
  return b;
};

const conflictText = (c) => {
  const port = `${PORT_NAMES[c.name] ?? c.name} 포트 ${c.port}`;
  if (c.project) return `${port}: "${c.project}" 서버가 사용 중입니다. 그 서버를 끄거나 임시 포트로 실행하세요.`;
  if (c.reserved) return `${port}: Windows가 예약한 포트라 쓸 수 없습니다.`;
  if (c.process) return `${port}: 허브 밖의 프로그램 ${c.process}(PID ${c.pid})이 사용 중입니다. 허브는 이 프로그램을 종료하지 않습니다.`;
  return `${port}: 다른 프로그램이 사용 중입니다.`;
};

const linkRow = (label, url, note, { active = true, text = url } = {}) => el("div", { class: "link-row" },
  el("div", { class: "label" }, label),
  url ? el("div", { class: "link" }, active ? el("a", { href: url, title: url }, text) : el("span", { class: "address" }, text), copyButton(url)) : el("div", { class: "muted" }, "없음"),
  note ? el("div", { class: "note" }, note) : null,
);

export const projectOverview = (id, refresh, { compact = false } = {}) => {
  // 목록에서는 한 줄로 보이도록 짧은 이름을 쓰고 가장 최근 변경 1개만 보여준다
  const limit = compact ? 1 : 5;
  const usage = el("span", { class: "usage-text" });
  const links = el("div", { class: "links" });
  const changes = el("div", { class: "changes" });
  const body = el("div");
  const message = el("p", { class: "problem", role: "alert", hidden: true });
  const status = el("div", { class: "status" }, body, message);
  const log = el("pre", { class: "log", tabindex: "0", "aria-label": "서버 로그", hidden: true });
  const details = el("div", { class: "details" });
  const node = el("div", { class: compact ? "overview compact" : "overview" }, el("div", { class: "main" }, links, changes), status, log, compact ? null : details);
  const shown = new Map();
  // 바뀐 부분만 다시 그려 선택과 초점을 유지한다
  const draw = (target, value, render) => {
    const text = JSON.stringify(value);
    if (shown.get(target) === text) return;
    shown.set(target, text);
    target.replaceChildren(...render(value).flat().filter(Boolean));
  };
  let last = "";
  let busy = false;

  const loadLog = async () => {
    if (log.hidden) return;
    const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 30;
    const text = (await getJson(`/api/projects/${id}/logs`)).lines.join("\n") || "로그가 없습니다.";
    if (text === log.textContent) return;
    log.textContent = text;
    if (atEnd) log.scrollTop = log.scrollHeight;
  };

  const send = async (action, data) => {
    if (busy) return;
    busy = true;
    message.hidden = true;
    for (const b of body.querySelectorAll("button")) b.disabled = true;
    try {
      const { memory } = action === "start" ? await getJson("/api/system") : {};
      const free = memory ? memory.total - memory.used : Infinity;
      const go = free >= LOW_MEMORY || confirm(`PC의 여유 메모리가 ${(free / 1024 ** 3).toFixed(1)}GB뿐입니다. 그래도 켤까요?`);
      if (go) await postJson(`/api/projects/${id}/${action}`, data);
    } catch (e) {
      message.textContent = e instanceof TypeError ? "허브에 연결할 수 없습니다." : e.message;
      message.hidden = false;
    }
    busy = false;
    last = "";
    await refresh();
  };

  const start = (mode, temporary = false) => send("start", { mode, temporary });
  const inUse = (what) => confirm(`다른 사람이 쓰고 있을 수 있습니다. ${what}`);

  const actions = (s) => {
    const logLabel = () => (log.hidden ? (compact ? "로그" : "로그 보기") : "로그 닫기");
    const toggle = button(logLabel(), async () => {
      log.hidden = !log.hidden;
      toggle.textContent = logLabel();
      await loadLog();
      log.scrollTop = log.scrollHeight;
    });
    if (s.state === "building") return [button("취소", () => send("stop")), toggle];
    if (s.state === "starting") return [button("끄기", () => send("stop")), toggle];
    if (s.state === "stopping") return [toggle];
    if (s.state === "running") {
      return [
        button("끄기", () => inUse("서버를 끌까요?") && send("stop")),
        button("재시작", () => inUse("현재 코드로 다시 빌드해 재시작할까요?") && send("restart")),
        toggle,
      ];
    }
    if (s.state === "conflict") {
      return [
        button("다시 확인", () => start(s.mode), { class: "btn primary" }),
        button("임시 포트로 실행", () => start(s.mode, true), { disabled: !s.canUseTemporary }),
        button("닫기", () => send("stop")),
        toggle,
      ];
    }
    return [
      ...Object.entries(MODES).filter(([mode]) => s.modes.includes(mode)).map(([mode, label]) => button(compact ? `${label.replace(" 모드", "")} 켜기` : `${label}로 켜기`, () => start(mode), { class: mode === "mock" ? "btn primary" : "btn", disabled: s.configErrors.length > 0 })),
      s.state === "failed" ? toggle : null,
    ];
  };

  const render = (s) => {
    const idle = ["stopped", "failed"].includes(s.state);
    const off = !s.modes.length && !s.configErrors.length && s.state === "stopped";
    body.replaceChildren(
      ...[
        el("div", { class: `state ${s.state}`, role: "status" }, STATES[s.state]),
        !idle && s.mode ? el("div", { class: `mode ${s.mode}` }, MODES[s.mode]) : null,
        s.restartNeeded || (!idle && s.git?.dirty) ? el("div", { class: "row" },
          s.restartNeeded ? el("span", { class: "tag warn" }, "재시작 필요") : null,
          s.git?.dirty ? el("span", { class: "tag warn" }, "작업 중 코드 포함") : null,
        ) : null,
        usage,
        s.error ? el("p", { class: "problem" }, s.error) : null,
        ...s.conflicts.map((c) => el("p", { class: "problem" }, conflictText(c))),
        s.state === "conflict" && !s.canUseTemporary ? el("p", { class: "muted" }, "바꿀 수 없는 포트가 있어 임시 포트로 실행할 수 없습니다. 위 포트를 비운 뒤 다시 확인하세요.") : null,
        ...s.configErrors.map((e) => el("p", { class: "problem" }, `등록 정보 오류: ${e}`)),
        off ? el("p", { class: "muted" }, "켜기 설정이 등록되지 않았습니다.") : el("div", { class: "row" }, actions(s)),
      ].filter(Boolean),
    );
  };

  const renderLinks = ({ spec, server, ports, on, temporary }) => {
    const names = Object.entries(ports).map(([k, v]) => `${PORT_NAMES[k] ?? k} ${v}`).join(", ");
    const note = (parts) => (parts.some(Boolean) ? parts : null);
    return [
      linkRow("명세 원본", spec, spec || compact ? null : "하네스에서 명세를 게시하면 표시됩니다.", compact ? { text: "openapi.json" } : {}),
      linkRow("서버 주소", server, note([names && !compact ? `포트 ${names}` : null, on || compact ? null : names ? " (서버를 켜면 접속할 수 있습니다)" : null, temporary ? el("strong", { class: "problem" }, " 임시 포트라 평소와 주소가 다릅니다. FE 앱의 API 주소도 바꾸세요.") : null]), { active: on, ...(compact && server && { text: new URL(server).host }) }),
    ];
  };

  const renderChanges = ({ items, count }) => [
    el("div", { class: "label" }, "변경 이력", count > limit ? el("a", { href: `/projects/${id}#changes` }, `전체 ${count}개 보기`) : null),
    items.length ? el("ul", {}, items.slice(0, limit).map((c) => el("li", { class: isRecent(c.changedAt) ? "recent" : null },
      el("span", { class: "date" }, formatDate(c.changedAt)),
      el("span", { class: `tag ${c.kind}` }, KINDS[c.kind]),
      el("span", { class: "what" }, el("strong", {}, c.summary ?? c.id), " ", el("code", {}, `${c.method} ${c.path}`)),
    ))) : el("div", { class: "muted" }, "아직 없음"),
  ];

  const renderDetails = ({ git, spec, stale, server }) => [
    el("span", {}, "브랜치 ", gitText(git)),
    spec ? el("span", {}, `명세 v${spec.version} `, el("span", { class: `tag ${spec.stage}` }, STAGES[spec.stage]), ` API ${spec.apiCount}개${spec.eventCount ? `, 이벤트 ${spec.eventCount}개` : ""}, ${formatDate(spec.publishedAt)} 게시`) : null,
    server.git ? el("span", {}, `실행한 코드 ${server.git.branch ?? "분리된 HEAD"} ${server.git.commit ?? ""}${server.startedAt ? `, ${formatDate(server.startedAt)} 시작` : ""}`) : null,
    stale ? el("span", {}, "작업 폴더에 게시 안 된 명세 변경이 있습니다.") : null,
  ];

  const update = ({ server, spec, links: to, git, stale }) => {
    const { usage: u, ...rest } = server;
    const on = ["starting", "running"].includes(server.state);
    const ports = Object.keys(server.ports).length ? server.ports : server.fixedPorts;
    draw(links, { spec: to?.spec, server: to?.server, ports, on, temporary: on && server.temporary }, renderLinks);
    draw(changes, { items: spec?.changes ?? [], count: spec?.changeCount ?? 0 }, renderChanges);
    draw(details, { git: git && { ...git, subject: undefined }, spec: spec && { ...spec, changes: undefined }, stale, server: { git: server.git, startedAt: server.startedAt } }, renderDetails);
    usage.textContent = u ? `${u.cpu === null ? "" : `CPU ${u.cpu}%, `}메모리 ${Math.round(u.memory / 1024 ** 2).toLocaleString()}MB` : "";
    const text = JSON.stringify(rest);
    if (!busy && text !== last) {
      last = text;
      render(rest);
    }
    loadLog().catch(() => {});
  };
  return { node, update };
};
