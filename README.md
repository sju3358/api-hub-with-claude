# api-hub-with-claude

여러 백엔드의 API 명세를 한곳에서 보고, 필요한 서버를 켜서 바로 테스트하는 **로컬 네트워크용 API 허브**입니다. [harness-with-claude](https://github.com/sju3358/harness-with-claude)와 함께 쓰도록 만듭니다.

> **현재 상태: 1차 개발 완료.** 명세 보기, API별 변경일, 서버 켜기/끄기, API 테스트가 동작합니다. 서버 켜기/끄기는 Windows에서만 지원합니다. 상세 기획은 [docs/PRD.md](docs/PRD.md), 진행 상황은 [docs/PROGRESS.md](docs/PROGRESS.md)에 있습니다.

## 해결하려는 문제

- API가 바뀔 때마다 문서를 정리해 따로 공유해야 합니다.
- 프론트엔드 개발자가 테스트하려면 백엔드 개발자가 서버를 직접 띄워 줘야 합니다.
- 프로젝트마다 명세 형식과 실행 방법이 다릅니다.

## 주요 기능

| 기능 | 설명 |
| --- | --- |
| API 명세 | 모든 프로젝트의 OpenAPI 명세를 같은 Swagger UI로 표시. SSE와 Socket.IO는 `실시간` 탭에서 연결해 이벤트를 주고받음 |
| 명세 원본 링크 | REST와 Socket.IO가 모두 들어 있는 `openapi.json` 주소를 제공. 코드 생성 도구나 AI에 주소만 전달하면 됨 |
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

### 서버 켜기 설정

`docs/project.md`에 Mock 실행 명령이 있으면 게시할 때 포트와 켜기 설정(Mock 모드, API 모드)이 자동으로 등록됩니다(`auto: true`). 게시할 때마다 최신 값으로 바뀌므로 직접 고치려면 `auto`를 지웁니다. API 모드는 프로젝트의 설정 파일에 적힌 DB와 장비에 그대로 연결합니다. 직접 설정할 때는 `projects.local.json`에 아래 항목을 적습니다. 전체 예시는 [projects.example.json](projects.example.json)에 있습니다.

| 항목 | 설명 |
| --- | --- |
| `modes` | 켤 수 있는 모드(`mock`, `api`). 막을 모드는 뺍니다 |
| `ports` | `http`는 필수입니다. 숫자만 적으면 `SERVER_PORT`로 전달합니다. `{ "port": 8011, "env": "SOCKET_PORT" }`처럼 환경 변수 이름을 정할 수 있고, `http` 외의 포트에 `env`가 없으면 바꿀 수 없는 포트로 봅니다 |
| `type` | `spring-gradle`이면 빌드·실행 명령이 자동으로 정해집니다. JDK 25로 빌드하며, 하위 모듈은 `module`에 적습니다 |
| `build`, `run` | 다른 스택의 명령. 문자열 배열로 적습니다. `run`은 명령 한 줄로도 적을 수 있고, `build`는 생략할 수 있습니다 |
| `readyCheck` | 준비가 끝나면 200번대로 응답하는 경로. 생략하면 HTTP 응답 여부만 봅니다 |
| `env` | API 모드에만 적용할 환경 변수 |
| `mockEnv` | Mock 모드에만 적용할 환경 변수. DB 주소 등을 연결할 수 없는 값으로 덮어써 실제 연결을 막습니다 |
| `inheritEnv` | API 모드에 넘길 PC 환경 변수 이름. **적지 않은 PC 환경 변수는 전달하지 않으므로** DB 암호 등은 여기에 적습니다 |

포트는 8010부터 10 단위로 배정합니다. 8900~8999는 임시 포트로 쓰므로 배정하지 않습니다.

### Windows 서비스로 등록

PC를 켜면 자동으로 시작하고, 같은 서브넷에서 허브와 프로젝트 포트(8010~8999)에 접속할 수 있게 합니다. [NSSM](https://nssm.cc)이 필요합니다. 관리자 PowerShell에서 실행합니다.

```powershell
powershell -ExecutionPolicy Bypass -File scripts\service.ps1             # 등록
powershell -ExecutionPolicy Bypass -File scripts\service.ps1 -Uninstall  # 제거
Restart-Service api-hub                                                  # 허브 코드를 고친 뒤 반영
```

- 시스템 계정(LocalSystem)으로 실행하므로 암호가 필요 없습니다. 대신 **허브가 켜는 프로젝트 서버도 PC 전체 권한으로 실행됩니다.** 믿을 수 있는 네트워크에서만 쓰세요.
- 사용자 환경 변수는 읽지 못합니다. `inheritEnv`에 적을 값은 시스템 환경 변수로 등록하고 서비스를 다시 시작합니다.
- 로그는 `data/hub.log`에 남습니다.

### 테스트

```bash
npm test
```

## 보안

- **신뢰할 수 있는 로컬 네트워크에서만 사용하세요.** 로그인 기능이 없어 접속한 사람은 누구나 등록된 서버를 켜고 끌 수 있습니다. 인터넷에 공개하지 마세요.
- 웹에서는 미리 등록한 프로젝트만 실행할 수 있고, 임의의 명령은 받지 않습니다.
- 실제 장비나 운영 시스템에 연결되는 백엔드는 연동을 끈 설정으로만 등록하세요.
- 프로젝트 이름, 경로, 명세 등은 `local/`, `data/`, `*.local.*`에만 두며 Git에 올리지 않습니다.
