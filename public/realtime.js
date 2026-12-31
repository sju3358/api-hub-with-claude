// SSE와 Socket.IO 명세 표시와 테스트. Swagger UI는 끝나지 않는 연결을 다루지 못해 따로 만든다
import { el, fieldRows } from "./common.js";

const DIRECTIONS = { "server-to-client": "서버 → 클라이언트", "client-to-server": "클라이언트 → 서버" };
const MAX_ENTRIES = 200;
const NOT_RUNNING = "서버가 꺼져 있습니다. 먼저 서버를 켜세요.";

const button = (label, onclick, props = {}) => {
  const b = el("button", { type: "button", class: "btn", ...props }, label);
  b.addEventListener("click", onclick);
  return b;
};

const pretty = (data) => {
  try {
    return JSON.stringify(typeof data === "string" ? JSON.parse(data) : data, null, 2);
  } catch {
    return data;
  }
};

const createLogView = () => {
  const list = el("div", { class: "log events", tabindex: "0", "aria-label": "주고받은 이벤트" });
  const node = el("div", { hidden: true }, el("div", { class: "row" }, button("기록 지우기", () => { list.replaceChildren(); node.hidden = true; })), list);
  return {
    node,
    add: (text, data) => {
      const atEnd = node.hidden || list.scrollHeight - list.scrollTop - list.clientHeight < 30;
      node.hidden = false;
      list.append(el("div", { class: "entry" }, el("time", {}, new Date().toTimeString().slice(0, 8)), " ", el("strong", {}, text), data === undefined ? null : el("div", {}, pretty(data))));
      if (list.childElementCount > MAX_ENTRIES) list.firstChild.remove();
      if (atEnd) list.scrollTop = list.scrollHeight;
    },
  };
};

const samplesOf = ({ example, examples }) => [example, ...Object.values(examples ?? {}).map((e) => e.value)].filter((v) => v !== undefined);

const payload = (spec, title, media) => [
  el("h3", {}, title),
  el("div", { class: "scroll" }, el("table", {},
    el("thead", {}, el("tr", {}, ["필드", "타입", "필수", "설명"].map((h) => el("th", { scope: "col" }, h)))),
    el("tbody", {}, fieldRows(spec, media.schema).map((f) => el("tr", {},
      el("td", {}, el("code", {}, f.name)), el("td", {}, f.type), el("td", { class: "nowrap" }, f.required ? "필수" : "선택"), el("td", {}, f.description)))),
  )),
  el("h3", {}, "예시"),
  samplesOf(media).map((v) => el("pre", {}, el("code", {}, JSON.stringify(v, null, 2)))),
];

// 응답을 끊길 때까지 읽으며 이벤트마다 onEvent를 부른다
const readStream = async (res, onEvent) => {
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer = (buffer + value).replace(/\r\n/g, "\n");
    let end;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const lines = buffer.slice(0, end).split("\n");
      buffer = buffer.slice(end + 2);
      const field = (name) => lines.filter((l) => l.startsWith(`${name}:`)).map((l) => l.slice(name.length + 1).replace(/^ /, ""));
      if (field("data").length) onEvent(field("event")[0] ?? "message", field("data").join("\n"));
    }
  }
};

// SSE 연결 테스트. API 명세 탭과 실시간 탭이 함께 쓴다
export const streamTester = ({ path, method, op }, base, isRunning) => {
  const log = createLogView();
  const filled = path.replace(/\{([^}]+)\}/g, (all, name) => {
    const p = (op.parameters ?? []).find((x) => x.in === "path" && x.name === name);
    return p?.example === undefined ? all : encodeURIComponent(p.example);
  });
  const input = el("input", { type: "text", value: filled, "aria-label": "요청 경로" });
  let abort = null;
  const toggle = button("연결", async () => {
    if (abort) return abort.abort();
    if (!isRunning()) return log.add(NOT_RUNNING);
    abort = new AbortController();
    toggle.textContent = "연결 끊기";
    try {
      const res = await fetch(base + input.value, { method: method.toUpperCase(), headers: { Accept: "text/event-stream" }, signal: abort.signal });
      if (!res.ok) log.add(`연결 실패 ${res.status}`, await res.text());
      else {
        log.add("연결됨");
        await readStream(res, (name, data) => log.add(`받음 ${name}`, data));
        log.add("서버가 연결을 끊음");
      }
    } catch (e) {
      log.add(e.name === "AbortError" ? "연결 끊음" : `연결 오류: ${e.message}`);
    }
    abort = null;
    toggle.textContent = "연결";
    return undefined;
  }, { class: "btn primary" });
  return el("div", { class: "tester" }, input, el("div", { class: "row" }, toggle), log.node);
};

const streamPanel = (spec, stream, base, isRunning) => {
  const { path, op } = stream;
  const events = Object.values(op.responses).flatMap((r) => Object.entries(r.content?.["text/event-stream"]?.["x-events"] ?? {}));
  return el("details", { class: "event" },
    el("summary", {}, el("span", { class: "tag" }, "SSE"), " ", el("code", {}, path), ` ${op.summary} `, el("span", { class: "muted" }, op.operationId)),
    el("p", { class: "text" }, op.description),
    streamTester(stream, base, isRunning),
    events.map(([name, e]) => [el("p", { class: "text" }, el("code", {}, name), ` ${e.description}`), payload(spec, "데이터", e)]),
  );
};

const socketPanel = (id, spec, isRunning) => {
  const io = spec["x-socket-io"];
  const log = createLogView();
  const auth = el("textarea", { rows: 2, spellcheck: "false", placeholder: '{ "token": "..." }' });
  const sockets = new Map();
  const senders = [];
  const spaces = [...new Set(io.events.map((e) => e.namespace ?? "/"))];
  const supported = /^\D*[34](\D|$)/.test(io.clientVersion);

  const refresh = () => {
    toggle.textContent = sockets.size ? "연결 끊기" : "연결";
    for (const { node, space } of senders) node.disabled = !sockets.get(space)?.connected;
  };
  const toggle = button("연결", () => {
    if (sockets.size) {
      for (const s of sockets.values()) s.disconnect();
      sockets.clear();
      log.add("연결 끊음");
      return refresh();
    }
    if (!isRunning()) return log.add(NOT_RUNNING);
    let data;
    try {
      data = auth.value.trim() ? JSON.parse(auth.value) : {};
    } catch {
      return log.add("인증 정보가 JSON이 아닙니다.");
    }
    for (const space of spaces) {
      const at = spaces.length > 1 ? `${space} ` : "";
      // 허브를 거쳐 연결하므로 백엔드의 CORS 설정과 관계없이 테스트할 수 있다
      const s = window.io(location.origin + (space === "/" ? "" : space), { path: `/socket/${id}${io.path ?? "/socket.io"}`, transports: ["websocket"], auth: data, reconnection: false, forceNew: true });
      sockets.set(space, s);
      const closed = (text) => {
        if (sockets.get(space) !== s) return;
        sockets.delete(space);
        log.add(at + text);
        refresh();
      };
      s.on("connect", () => { log.add(`${at}연결됨`); refresh(); });
      s.on("connect_error", (e) => { s.disconnect(); closed(`연결 실패: ${e.message}`); });
      s.on("disconnect", (reason) => closed(`연결 끊김: ${reason}`));
      s.onAny((name, ...args) => {
        const reply = typeof args.at(-1) === "function" ? args.pop() : null;
        log.add(`${at}받음 ${name}`, args.length > 1 ? args : args[0]);
        if (reply) log.add(`${at}서버가 ${name}의 응답(ack)을 기다립니다. 이 화면은 응답을 보내지 않습니다.`);
      });
    }
    return refresh();
  }, { class: "btn primary", disabled: !supported });

  const sender = (e) => {
    const body = el("textarea", { rows: 4, spellcheck: "false", "aria-label": `${e.name} 데이터` });
    const sample = samplesOf(e)[0];
    body.value = sample === null ? "" : JSON.stringify(sample, null, 2);
    const space = e.namespace ?? "/";
    const send = button("보내기", () => {
      let args;
      try {
        args = body.value.trim() ? [JSON.parse(body.value)] : [];
      } catch {
        return log.add(`${e.name}: 데이터가 JSON이 아닙니다.`);
      }
      log.add(`보냄 ${e.name}`, args[0]);
      const s = sockets.get(space);
      if (!e.ack) return s.emit(e.name, ...args);
      return s.timeout(10_000).emit(e.name, ...args, (err, ...reply) => log.add(`응답 ${e.name}`, err ? "10초 안에 오지 않음" : reply.length > 1 ? reply : reply[0]));
    }, { disabled: true });
    senders.push({ node: send, space });
    return [el("h3", {}, "보내기"), body, el("div", { class: "row" }, send)];
  };

  return [
    el("dl", { class: "facts" },
      el("dt", {}, "socket.io-client"), el("dd", {}, io.clientVersion),
      el("dt", {}, "path"), el("dd", {}, el("code", {}, io.path ?? "/socket.io")),
      el("dt", {}, "연결 방법"), el("dd", { class: "text" }, io.description),
    ),
    el("div", { class: "connect" },
      supported ? null : el("p", { class: "problem" }, "이 화면에서는 socket.io-client 3.x, 4.x 서버만 테스트할 수 있습니다."),
      el("label", {}, "인증 정보(auth, JSON). 필요 없으면 비워 두세요.", auth),
      el("div", { class: "row" }, toggle), log.node),
    ...io.events.map((e) => el("details", { class: "event" },
      el("summary", {}, el("span", { class: "tag" }, DIRECTIONS[e.direction]), " ", el("code", {}, e.name), ` ${e.summary} `, el("span", { class: "muted" }, `${e.id} ${e["x-api-status"]}`)),
      e.namespace ? el("p", {}, "namespace: ", el("code", {}, e.namespace)) : null,
      el("p", { class: "text" }, e.description),
      e.direction === "client-to-server" ? sender(e) : null,
      payload(spec, "데이터", e),
      e.ack ? [el("p", { class: "text" }, `응답(ack): ${e.ack.description}`), payload(spec, "ack 데이터", e.ack)] : null,
    )),
  ];
};

export const realtimePanel = ({ id, spec, streams, base, isRunning }) => [
  ...streams.map((s) => streamPanel(spec, s, base, isRunning)),
  ...(spec["x-socket-io"] ? socketPanel(id, spec, isRunning) : []),
];
