// 서버 켜기/끄기 영역. 목록과 상세 화면이 함께 쓴다
import { el, formatDate, getJson, postJson } from "./common.js";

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

export const serverPanel = (id, refresh) => {
  const usage = el("span", { class: "usage-text" });
  const body = el("div");
  const message = el("p", { class: "problem", role: "alert", hidden: true });
  const log = el("pre", { class: "log", tabindex: "0", "aria-label": "서버 로그", hidden: true });
  const node = el("div", { class: "server" }, body, message, log);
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
    const toggle = button(log.hidden ? "로그 보기" : "로그 닫기", async () => {
      log.hidden = !log.hidden;
      toggle.textContent = log.hidden ? "로그 보기" : "로그 닫기";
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
      ...Object.entries(MODES).map(([mode, label]) => button(`${label}로 켜기`, () => start(mode), { class: mode === "mock" ? "btn primary" : "btn", disabled: !s.modes.includes(mode) || s.configErrors.length > 0 })),
      s.state === "failed" ? toggle : null,
    ];
  };

  const render = (s) => {
    const on = ["starting", "running"].includes(s.state);
    const address = `http://${location.hostname}:${s.ports.http}`;
    const extra = Object.entries(s.ports).filter(([k]) => k !== "http").map(([k, v]) => `${PORT_NAMES[k] ?? k} ${v}`).join(", ");
    const missing = [
      s.modes.includes("mock") ? null : "Mock 모드 미구현",
      s.modes.includes("api") ? null : "API 모드는 외부 장비 연결 확인 전이라 꺼 두었습니다",
    ].filter(Boolean);
    const idle = ["stopped", "failed"].includes(s.state);
    body.replaceChildren(
      ...[
        el("div", { class: "row" },
          el("span", { class: `state ${s.state}`, role: "status" }, STATES[s.state]),
          !idle && s.mode ? el("span", { class: `tag ${s.mode === "mock" ? "changed" : "warn"}` }, MODES[s.mode]) : null,
          s.restartNeeded ? el("span", { class: "tag warn" }, "재시작 필요") : null,
          s.git?.dirty ? el("span", { class: "tag warn" }, "작업 중 코드 포함") : null,
          usage,
        ),
        on ? el("p", {}, "주소 ", el("a", { href: address }, address), s.temporary ? el("span", { class: "tag removed" }, "임시 포트") : null, extra ? ` (${extra})` : null) : null,
        on && s.temporary ? el("p", { class: "problem" }, "평소와 주소가 다릅니다. FE 앱의 API 주소도 바꿔야 합니다.") : null,
        on && s.git ? el("p", { class: "muted" }, `실행한 코드: ${s.git.branch ?? "분리된 HEAD"} ${s.git.commit ?? ""}${s.startedAt ? `, ${formatDate(s.startedAt)} 시작` : ""}`) : null,
        s.error ? el("p", { class: "problem" }, s.error) : null,
        ...s.conflicts.map((c) => el("p", { class: "problem" }, conflictText(c))),
        s.state === "conflict" && !s.canUseTemporary ? el("p", { class: "muted" }, "바꿀 수 없는 포트가 있어 임시 포트로 실행할 수 없습니다. 위 포트를 비운 뒤 다시 확인하세요.") : null,
        ...s.configErrors.map((e) => el("p", { class: "problem" }, `등록 정보 오류: ${e}`)),
        el("div", { class: "row" }, actions(s)),
        idle && missing.length ? el("p", { class: "muted" }, `${missing.join(". ")}.`) : null,
      ].filter(Boolean),
    );
  };

  const update = (server) => {
    const { usage: u, ...rest } = server;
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
