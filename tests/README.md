# 화면 회귀 시험 (Playwright)

PC 서버 화면과 앱(안드로이드) 화면을 Chromium으로 자동 조작해서, 예전에 고친 것이 다시 망가지지 않았는지 확인해요.
GitHub에서는 `main`에 올리거나 PR을 열 때마다 `.github/workflows/test.yml`이 저절로 돌려요.

## 로컬에서 돌리기

```bash
cd tests && npm ci            # 또는 npm i -D playwright (전역 설치가 있으면 생략 가능)
npx playwright install chromium   # 처음 한 번 (리눅스는 --with-deps)
cd .. && bash tests/run_all.sh          # 전부
bash tests/run_all.sh tabs lic          # 몇 개만
bash tests/check_syntax.sh              # 문법 검사만 (빠름)
node tests/unit/latency.test.mjs        # 단위 시험 (브라우저 없이)
```

`run_all.sh`가 하는 일:

1. PC 서버(`server/app.py`, 포트 8781)를 임시 받기·보관함 폴더로 띄우고 (`.venv/bin/python`이 있으면 그것으로)
2. 앱 화면 서버(`tests/serve_app.js`, 포트 8795)를 띄운 뒤
3. `tests/e2e/*.js`를 하나씩(시험마다 제한 시간) 돌리고 결과 표를 보여 줘요.
4. 끝나면 **자기가 띄운 서버만** 꺼요. 실패가 하나라도 있으면 종료 코드 1.

포트가 이미 쓰이고 있으면 멈춰요. 다른 포트를 쓰려면
`SM_PC_URL=http://localhost:8881 SM_APP_URL=http://localhost:8895 bash tests/run_all.sh`,
이미 떠 있는 서버를 그대로 쓰려면 `SM_REUSE_SERVERS=1`.
화면 사진·기록은 `SM_OUT` 폴더(기본: 임시 폴더, 끝에 경로를 알려 줌)에 남아요.

## 앱 화면은 `web/`으로

앱 빌드(`mobile/www`, Pyodide 등 약 250MB) 없이 `web/`을 앱처럼 보여 줘요.
`serve_app.js`가 `prepare-www.mjs`의 작은 부분(index.html의 capacitor.js 줄, 빈 `vendor/capacitor.js`, `version.txt`)만 흉내 내고,
기기 기능은 각 시험이 가짜 `window.Capacitor`로 대신해요. 실제 빌드로 확인하려면 `SM_APP_ROOT=mobile/www bash tests/run_all.sh`.

## 시험 목록

| 파일 | 대상 | 내용 |
|---|---|---|
| uiA | PC | 시작 화면 · 연습 메뉴 · 마디 강조 · 되돌리기 알림 · 아이패드 |
| bC | PC | 오선 눌러 입력 · 가상 MIDI · 코드 반주 · 확인할 음 · 녹음 |
| tabs | PC | 여러 악보 열기·바꾸기·닫기 · 다시 불러오기 |
| amt | PC | WAV 내보내기 → 자동 채보 → 악보 |
| tabs_app · menu_all · lic · playui · savedlg · side · fix65 | 앱 | 휴대폰 화면 · 메뉴 · 사용 허가 · 저장 창 · 옆 창 · 6.5 수정 사항 |
| latrec | 앱 | 녹음 지연 보정 · 카운트인 녹음 위치 · ±로 맞춘 값 기억 · 자동으로 재기 실패 안내 (가짜 마이크) |
| unit/latency.test.mjs | 단위 | 딸깍 소리로 녹음 지연 재기 (latency.js) |
| tiles | 앱+PC | 시작 화면 타일 · 촬영 · 사진/MusicXML 열기 |
| cap | 앱 | 유튜브 소리 받기 (가짜 YT 플레이어) |

**로컬 전용 시험: 지금은 없어요** — 13개 모두 `web/`으로 CI에서 돌아요.
`mobile/www`에만 있는 파일이 필요한 시험을 새로 만들면 `skip('이유')`(종료 코드 77 → 표에 SKIP)로 CI에서 건너뛰게 해 주세요.

## 새 시험 만들기

`tests/e2e/이름.js`를 만들고 `run_all.sh`의 `TESTS` 목록에 넣어요. `tests/lib/common.js`의
`PC`·`APP`(주소), `mockCapacitor(page)`(앱인 척), `fixture('파일')`, `out('사진.png')`, `finish({ errs, bad })`, `run(async () => …)`을 쓰면 돼요.
시험 파일은 `tests/fixtures/`에 (작게, 2MB 아래로).
