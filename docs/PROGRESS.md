# 작업 계획과 진행 상황

세션이 끊겨도 이 문서만 보고 이어 갈 수 있게 한다. 기획 기준은 [PRD.md](PRD.md)다. 이 저장소는 공개이므로 프로젝트 이름, 경로, IP는 여기에 적지 않고 Git에서 제외된 `local/targets.md`에 적는다.

## 이어서 하는 방법

1. 이 문서의 "진행 위치"를 읽는다.
2. 해당 저장소의 `git status`와 `git diff`로 실제 상태를 확인한다. 문서와 다르면 실제 상태가 기준이다.
3. 한 묶음을 끝낼 때마다 체크 표시와 "진행 위치"를 갱신한다.

## 작업 순서

순서의 이유: 규칙이 먼저 있어야 허브와 프로젝트가 같은 기준을 따르고, 게시받을 허브가 있어야 프로젝트 전환 결과를 바로 확인할 수 있다.

### 1단계. 하네스 규칙과 단계 추가 (`harness-with-claude`, 브랜치 `feat/api-hub`)

- [ ] 1-1 `docs/api/openapi.json` 템플릿, 작성 규칙 검사 `scripts/check-openapi.mjs`
- [ ] 1-2 `check-api.mjs`, `check-trace.sh`, 승인 해시가 `openapi.json`을 읽게 변경. 전환 전 프로젝트의 md도 계속 지원
- [ ] 1-3 Mock 모드 규약 `docs/rules/mock-mode.md`, 검증 스크립트 `scripts/check-mock.mjs`, `mock-verify` 스킬
- [ ] 1-4 게시 스크립트 `scripts/publish-api.mjs`, `api-publish` 스킬
- [ ] 1-5 기존 스킬, 에이전트, `workflow.md`, README에 단계 반영
- [ ] 1-6 하네스 자체 테스트 추가와 전체 통과
- [ ] 1-7 사용자 확인 뒤 커밋·push. push하면 하네스를 쓰는 모든 프로젝트에 업데이트 알림이 뜬다

### 2단계. 허브: 명세 화면

- [ ] 2-1 서버 골격, 프로젝트 등록, 게시 API와 변경일 계산(F-07)
- [ ] 2-2 프로젝트 목록·브랜치(F-01), 명세 화면(F-02), PC 리소스(F-05)

### 3단계. 1차 대상 프로젝트 전환

- [ ] 3-1 하네스 업데이트, 명세를 `openapi.json`으로 전환
- [ ] 3-2 Mock 모드 구현과 검증, 허브에 게시

진행 중인 티켓과 섞이지 않도록 그 프로젝트의 하네스 절차(별도 티켓, 승인)를 따른다.

### 4단계. 허브: 서버 제어

- [ ] 4-1 켜기/끄기, 포트 충돌 처리(F-03), 모드 선택(F-06)
- [ ] 4-2 API 테스트(F-04), 서버별 리소스

### 5단계. Windows 서비스 등록

- [ ] 5-1 자동 시작, 방화벽

## 하네스와 허브의 약속

### 게시 API

`POST {API_HUB_URL}/api/projects/{id}/specs` (같은 PC에서만 허용)

```json
{
  "stage": "designed",
  "branch": "feat/sample",
  "commit": "0123abc",
  "openapi": {},
  "readme": "# ..."
}
```

- `stage`: `designed`(설계됨) 또는 `implemented`(구현됨)
- 성공: `200`과 `{ "changed": [{ "id": "API-001", "kind": "added|changed|removed" }] }`
- 실패: `400` 명세 오류, `403` 다른 PC에서 호출, `404` 등록되지 않은 프로젝트

### Mock 모드

`MOCK_MODE=true`로 기동한다. 응답 헤더 `X-Mock-Mode: true`, 에러 지정 헤더 `X-Mock-Status`. 자세한 규약은 PRD F-06에 있다.

## 진행 위치

- 2026-12-31: PRD 확정. 1단계 시작 전.
