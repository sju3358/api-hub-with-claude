# 작업 계획과 진행 상황

세션이 끊겨도 이 문서만 보고 이어 갈 수 있게 한다. 기획 기준은 [PRD.md](PRD.md)다. 이 저장소는 공개이므로 프로젝트 이름, 경로, IP는 여기에 적지 않고 Git에서 제외된 `local/targets.md`에 적는다.

## 이어서 하는 방법

1. 이 문서의 "진행 위치"를 읽는다.
2. 해당 저장소의 `git status`와 `git diff`로 실제 상태를 확인한다. 문서와 다르면 실제 상태가 기준이다.
3. 한 묶음을 끝낼 때마다 체크 표시와 "진행 위치"를 갱신한다.

## 작업 순서

순서의 이유: 규칙이 먼저 있어야 허브와 프로젝트가 같은 기준을 따르고, 게시받을 허브가 있어야 프로젝트 전환 결과를 바로 확인할 수 있다.

### 1단계. 하네스 규칙과 단계 추가 (`harness-with-claude`, 브랜치 `feat/api-hub`)

- [x] 1-1 `docs/api/openapi.json` 템플릿, 작성 규칙 검사 `scripts/check-openapi.mjs`
- [x] 1-2 `check-api.mjs`, `check-trace.sh`, 승인 해시가 `openapi.json`을 읽게 변경. 전환 전 프로젝트의 md도 계속 지원
- [x] 1-3 Mock 모드 규약 `docs/rules/mock-mode.md`, 검증 스크립트 `scripts/check-mock.mjs`, `mock-verify` 스킬
- [x] 1-4 게시 스크립트 `scripts/publish-api.mjs`, `api-publish` 스킬
- [x] 1-5 기존 스킬, 에이전트, `workflow.md`, README에 단계 반영
- [x] 1-6 하네스 자체 테스트 추가와 전체 통과
- [x] 1-7 사용자 확인 뒤 커밋·push. push하면 하네스를 쓰는 모든 프로젝트에 업데이트 알림이 뜬다

### 2단계. 허브: 명세 화면

- [x] 2-1 서버 골격, 프로젝트 등록, 게시 명령과 변경일 계산(F-07)
- [x] 2-2 프로젝트 목록·브랜치(F-01), 명세 화면(F-02), PC 리소스(F-05)

### 3단계. 1차 대상 프로젝트 전환 (보류)

**사용자가 재개를 요청하기 전에는 그 프로젝트의 파일을 고치지 않는다**(2026-12-31, 다른 작업 진행 중). 4단계 허브 기능은 가상의 샘플 백엔드로 개발하고 검증한다.

- [ ] 3-1 하네스 업데이트, 명세를 `openapi.json`으로 전환
- [ ] 3-2 Mock 모드 구현과 검증, 허브에 게시

진행 중인 티켓과 섞이지 않도록 그 프로젝트의 하네스 절차(별도 티켓, 승인)를 따른다.

### 4단계. 허브: 서버 제어

- [x] 4-1 켜기/끄기, 포트 충돌 처리(F-03), 모드 선택(F-06)
- [x] 4-2 API 테스트(F-04), 서버별 리소스

### 5단계. Windows 서비스 등록

- [x] 5-1 등록 스크립트 `scripts/service.ps1` 작성
- [x] 5-2 NSSM 서비스 `api-hub` 등록(시스템 계정), 방화벽 허용
- [x] 5-3 재부팅 뒤 접속, 다른 PC에서 접속, IP 예약(사용자가 확인)

## 하네스와 허브의 약속

### 게시 명령

하네스가 `<허브 경로>/src/publish.mjs`를 실행하고 표준 입력으로 JSON을 보낸다. 허브 경로는 `git config harness.apiHubPath`다. 허브의 파일 형식은 허브만 알고, 하네스는 이 입출력만 안다.

- 입력: `{ id, name, path, stage, branch, commit, openapi, readme, mock? }`. `mock`은 `{ command, portEnv, socketPortEnv, env }`이고 있으면 켜기 설정을 자동 등록. `stage`는 `designed` 또는 `implemented`
- 성공: `{ "registered": true, "changed": [{ "id": "API-001", "kind": "added|changed|removed" }], "mockPort": 8010 }`. `mockPort`는 켜기 설정을 새로 등록하거나 바꿨을 때만
- 실패: exit 1과 `{ "error": "...", "detail": ["..."] }`

### Mock 모드

`MOCK_MODE=true`로 기동한다. 응답 헤더 `X-Mock-Mode: true`, 에러 지정 헤더 `X-Mock-Status`. 자세한 규약은 PRD F-06에 있다.

## 진행 위치

- 2026-12-31: 1단계 완료. 하네스 `main`에 병합하고 push함. 검사: `hook-test.sh` 88개, `api-test.mjs` 44개 통과.
- 2단계 완료. `npm test` 16개 통과. 하네스의 게시 스크립트로 자동 등록과 게시까지 확인.
- 게시는 HTTP가 아니라 허브 경로의 `src/publish.mjs` 실행으로 한다(PRD v0.6).
- 4단계 완료. `npm test` 43개 통과(샘플 백엔드를 실제로 켜고 끔). Java 17로 설정한 임시 Spring 프로젝트의 JDK 25 빌드·실행과, 브라우저에서 켜기·Try it out·에러 지정·끄기를 확인.
- 5-2 완료. 서비스로 실행 중인 허브에서 임시 Spring 프로젝트의 빌드·실행·종료 확인. 허브 코드를 고치면 관리자 권한으로 `Restart-Service api-hub`가 필요하다.
- Socket.IO 명세 추가: `openapi.json`의 `x-socket-io`에 적고(하네스 `docs/rules/api-spec.md`), 허브는 `Socket.IO` 탭과 변경일에 표시한다. 명세 원본 링크 하나로 REST와 함께 전달된다. `npm test` 46개, 하네스 `api-test.mjs` 55개 통과.
- 목록과 상세 화면을 핵심 정보(명세 원본, 서버 주소, 변경 이력, 실행 상태, 모드) 중심으로 재구성. 주소는 허브 PC의 IP로 표시.
- SSE는 `API 명세` 탭에서도 테스트할 수 있다. 자동 등록은 Mock 모드와 API 모드를 함께 넣는다.
- Mock 모드 자동 등록과 `실시간` 탭(SSE·Socket.IO 테스트) 추가. 실제 Socket.IO 서버와 브라우저로 연결, 받기, 보내기, 응답 확인.
- 허브 경로(`git config --global harness.apiHubPath`)는 아직 저장하지 않았다. 사용자가 나중에 설정한다. 첫 게시 전에 필요하다.
- 다음: 3단계는 사용자가 요청할 때까지 보류.
- 제한: Swagger 화면은 SSE처럼 끝나지 않는 응답을 실시간으로 보여주지 못한다. SSE는 프로젝트 주소로 직접 연결해 확인한다.
- 미확인: 실제 프로젝트의 API 모드 실행(AC-22·24의 실제 DB와 장비 조건).
- 미확인: 새 하네스 단계를 실제 Claude 세션으로 처음부터 끝까지 진행해 보지 않음.
- `vendor/harness/`는 하네스 스크립트의 사본이다. 하네스에서 해당 파일을 고치면 다시 복사한다.
