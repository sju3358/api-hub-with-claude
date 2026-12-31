# api-hub-with-claude

여러 백엔드의 API 명세를 한곳에서 보고, 필요한 서버를 켜서 바로 테스트하는 **로컬 네트워크용 API 허브**입니다. [harness-with-claude](https://github.com/sju3358/harness-with-claude)와 함께 쓰도록 만듭니다.

> **현재 상태: 개발 중입니다.** 명세 보기, API별 변경일, 브랜치와 PC 리소스 표시까지 동작합니다. 서버 켜기/끄기와 API 테스트는 아직 없습니다. 상세 기획은 [docs/PRD.md](docs/PRD.md), 진행 상황은 [docs/PROGRESS.md](docs/PROGRESS.md)에 있습니다.

## 해결하려는 문제

- API가 바뀔 때마다 문서를 정리해 따로 공유해야 합니다.
- 프론트엔드 개발자가 테스트하려면 백엔드 개발자가 서버를 직접 띄워 줘야 합니다.
- 프로젝트마다 명세 형식과 실행 방법이 다릅니다.

## 주요 기능

| 기능 | 설명 |
| --- | --- |
| API 명세 | 모든 프로젝트의 OpenAPI 명세를 같은 Swagger UI로 표시 |
| 변경 확인 | API마다 마지막 변경일과 바뀐 내용을 표시 |
| 서버 켜기/끄기 | 웹에서 버튼으로 백엔드 실행과 종료 |
| 모드 선택 | DB와 외부 장비 없이 동작하는 Mock 모드, 실제 로직을 쓰는 API 모드 |
| API 테스트 | 명세 화면에서 바로 요청 전송 |
| 상태 표시 | 현재 Git 브랜치, 서버 상태, CPU·메모리 사용량 |

## 동작 방식

```mermaid
flowchart LR
    H[harness-with-claude] -->|명세 작성·검증| P[백엔드 프로젝트]
    H -->|명세 게시| A[api-hub-with-claude]
    F[프론트엔드 개발자] -->|명세 확인·테스트| A
    A -->|켜기·끄기·요청 전달| P
```

| 저장소 | 역할 |
| --- | --- |
| `harness-with-claude` | 명세와 Mock 모드를 만들고 검증한 뒤 허브에 게시 |
| 각 백엔드 프로젝트 | 명세 원본(`docs/api/openapi.json`)과 Mock 모드 구현을 보관 |
| `api-hub-with-claude` | 게시된 명세를 표시하고 서버를 제어 |

## 실행

Node.js 20 이상과 Git이 필요합니다.

```bash
npm install
npm start                                      # http://<이 PC의 IP>:8000
```

`projects.local.json`을 고치면 다시 시작하지 않아도 반영됩니다. 포트를 바꾸려면 환경 변수 `HUB_PORT`, 이 PC에서만 접속하려면 `HUB_HOST=127.0.0.1`을 지정합니다.

### 명세 게시

PC마다 한 번 허브 경로를 저장합니다.

```bash
git config --global harness.apiHubPath <이 저장소의 절대 경로>
```

하네스를 쓰는 프로젝트의 `docs/project.md`에 `- API 허브: 사용`과 `- 허브 프로젝트 ID:`가 있으면 하네스가 단계에 맞춰 자동으로 게시합니다. 처음 게시할 때 `projects.local.json`에 자동으로 등록되며, 허브가 꺼져 있어도 게시됩니다.

### 테스트

```bash
npm test
```

## 보안

- **신뢰할 수 있는 로컬 네트워크에서만 사용하세요.** 로그인 기능이 없어 접속한 사람은 누구나 등록된 서버를 켜고 끌 수 있습니다. 인터넷에 공개하지 마세요.
- 웹에서는 미리 등록한 프로젝트만 실행할 수 있고, 임의의 명령은 받지 않습니다.
- 실제 장비나 운영 시스템에 연결되는 백엔드는 연동을 끈 설정으로만 등록하세요.
- 프로젝트 이름, 경로, 명세 등은 `local/`, `data/`, `*.local.*`에만 두며 Git에 올리지 않습니다.
