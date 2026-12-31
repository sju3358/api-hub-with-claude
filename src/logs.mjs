// 빌드·실행 로그의 최근 500줄. 비밀값으로 보이는 부분은 저장하기 전에 가림
const MAX_LINES = 500;
const MAX_LENGTH = 2000;
const SECRET_NAME = /pass|pwd|secret|token|credential|api[-_]?key|private[-_]?key|access[-_]?key/i;
const PATTERNS = [
  [/\b(Bearer|Basic)\s+[\w\-.~+/=]{6,}/gi, "$1 ****"],
  [/([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@]+@/gi, "$1****@"],
  [/((?:[\w.-]*(?:password|passwd|pwd|secret|token|credential|api[-_]?key|private[-_]?key|access[-_]?key)[\w.-]*)["']?\s*[=:]\s*["']?)[^\s"',;&}]+/gi, "$1****"],
];
const utf8 = new TextDecoder("utf-8", { fatal: true });
const korean = new TextDecoder("euc-kr");
// ANSI 색상 코드
const COLOR = /\u001b\[[0-9;]*[A-Za-z]/g;

const decode = (buffer) => {
  try {
    return utf8.decode(buffer);
  } catch {
    return korean.decode(buffer);
  }
};

export const createLog = (env = {}) => {
  const lines = [];
  const secrets = Object.entries(env).filter(([k, v]) => SECRET_NAME.test(k) && v.length >= 4).map(([, v]) => v);
  const add = (text) => {
    let line = text.replace(COLOR, "").replace(/\r$/, "");
    for (const s of secrets) line = line.replaceAll(s, "****");
    for (const [re, to] of PATTERNS) line = line.replace(re, to);
    lines.push(line.slice(0, MAX_LENGTH));
    if (lines.length > MAX_LINES) lines.shift();
  };
  const attach = (stream) => {
    let rest = Buffer.alloc(0);
    stream.on("data", (chunk) => {
      rest = Buffer.concat([rest, chunk]);
      let i;
      while ((i = rest.indexOf(10)) >= 0) {
        add(decode(rest.subarray(0, i)));
        rest = rest.subarray(i + 1);
      }
      if (rest.length > 64 * 1024) {
        add(decode(rest));
        rest = Buffer.alloc(0);
      }
    });
    stream.on("end", () => rest.length && add(decode(rest)));
  };
  return { lines, add: (t) => add(`[허브] ${t}`), attach };
};
