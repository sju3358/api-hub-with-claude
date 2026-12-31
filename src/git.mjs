// 작업 폴더의 Git 상태를 읽기만 함. --no-optional-locks로 index를 갱신하지 않아 진행 중인 작업에 영향이 없음
import { execFile } from "node:child_process";

const TTL = 5000;
const cache = new Map();

const git = (path, args) =>
  new Promise((done) => {
    // 서비스 계정은 폴더 소유자와 달라 Git이 읽기를 거부하므로, 등록된 폴더만 이 명령에서 허용한다
    execFile("git", ["--no-optional-locks", "-c", `safe.directory=${path.replace(/\\/g, "/")}`, "-C", path, ...args], { timeout: 10_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, out) => done(err ? null : out));
  });

export const readGit = async (path) => {
  const [branch, log, status] = await Promise.all([
    git(path, ["branch", "--show-current"]),
    git(path, ["log", "-1", "--format=%h%x00%cI%x00%s"]),
    // 캐시처럼 Git에 추가한 적 없는 파일은 코드 변경이 아니므로 세지 않는다
    git(path, ["status", "--porcelain", "--untracked-files=no"]),
  ]);
  if (branch === null) return null;
  const [commit, committedAt, subject] = (log ?? "").trim().split("\0");
  return {
    branch: branch.trim() || null,
    commit: commit || null,
    committedAt: committedAt || null,
    subject: subject || null,
    dirty: status === null ? null : status.split("\n").filter(Boolean).length,
  };
};

export const gitInfo = (path) => {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  const value = readGit(path);
  cache.set(path, { at: Date.now(), value });
  return value;
};
