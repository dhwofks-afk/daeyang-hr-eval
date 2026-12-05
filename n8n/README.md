# n8n — 면담AX 워크플로우

관리자 화면 `/admin/interview-ax`(면담AX)가 호출하는 n8n 워크플로우와 테스트 자료.
모든 테스트 데이터는 가짜 데이터다.

## 파일
| 파일 | 내용 |
|---|---|
| `interview-ax-v6.json` | 워크플로우 내보내기 (대양롤랜트 면담AX 통합 워크플로우 v6.1, 게시 버전 3f45e2d7) |
| `tests/test-cases.json` | 테스트 케이스 23개 (D1~D9, T1~T11, C1~C3). 평가 입력 JSON(v6.1 `evaluation_input`, 예전 형식 `evaluation_input_v60`), 면담 입력 JSON, 예상 결과 |
| `tests/interview-ax-results-2026-12-05.xlsx` | 테스트 결과 시트 (컬럼_안내, 분석결과, 검토필요, 면담결과, 테스트 케이스) |
| `tests/interview-log-results.json` | 면담 요약 테스트 D4~C3 (20건) 응답 원문 |
| `tests/evaluation-v61-results.json` | v6.1 평가 분석 테스트 23건 응답 원문 |

설계서: `docs/18-면담AX.md`

## 다시 세우기 (새 n8n 계정)
1. n8n에서 Import from File → `interview-ax-v6.json`
2. 자격 증명 연결 (값은 저장소에 두지 않는다)
   - Google Gemini(PaLM) API: Gemini 노드 4개 (기본 `gemini-3.6-flash`, 예비 `gemini-3.5-flash-lite`)
   - Google Sheets OAuth2: Append 노드 3개
3. 구글 시트 준비: 탭 `분석결과`, `검토필요`, `면담결과`. 컬럼은 결과 xlsx의 `컬럼_안내` 시트와 같다.
   (v6.1의 `insight_scores` 칸은 분석결과·검토필요 탭 R열에 제목을 만든 뒤 Append 노드에 매핑한다)
   Append 노드 3개의 문서를 새 시트로 바꾼다.
4. 게시(Publish). Webhook 주소: `https://<계정>.app.n8n.cloud/webhook/daeyang-interview-ax` (POST)
5. 앱 설정 파일(.env.local)의 `VITE_N8N_WEBHOOK_URL`에 그 주소를 넣는다.

## 요청 형식
- 평가 분석: `mode` 없음 또는 `"mode": "evaluation"` → 분석결과 / 검토필요 시트
  - v6.1: 점수는 `questions: [{ id, field, factor, points, content, avg, count }]`(객관식 문항별 평균 1~5)로 보낸다. 서술형은 점수화하지 않는다. 자세한 형식은 설계서 4-2, 4-8
- 면담 요약: `"mode": "interview_log"` 필수 → 면담결과 시트
- 실패(AI·시트 오류) 시 HTTP 503 `{ ok: false, message, error_detail }`

## 알려진 제한
- n8n Cloud 앞단(Cloudflare)은 약 100초까지만 기다린다. Gemini가 그보다 늦으면 524.
- Gemini 무료 사용량을 넘으면 몇 시간 동안 실패한다. 테스트와 앱이 같은 키를 쓴다.
- 면담 입력 테스트: D1~D3 강영주, D4~C3 오재란 (2026-12-05, 20건 모두 HTTP 200).
