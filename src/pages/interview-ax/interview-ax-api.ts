// 면담AX — n8n Webhook 연동, Supabase/미리보기 데이터 수집, 엑셀 파싱, 로컬 상태 저장
import * as XLSX from "xlsx"
import { people as fakePeople, type Person } from "@/data/people"
import { questions as fakeQuestions } from "@/data/evaluations"
import { fakeOpinionsOf } from "@/pages/reports/report-fake-opinions"
import {
  isAdminSession,
  loadCurrentCycle,
  loadScoreData,
  type AdminCycle,
  type ScoreData,
} from "@/lib/admin-data"
import { supabase } from "@/lib/supabase"

export const DEFAULT_N8N_WEBHOOK_URL =
  import.meta.env.VITE_N8N_WEBHOOK_URL ||
  "https://dhwofks.app.n8n.cloud/webhook/daeyang-interview-ax"

export type InterviewStage = "미분석" | "검토필요" | "면담 전" | "면담 완료"

export type KeywordItem = {
  keyword: string
  category: string
  polarity: "강점" | "개선점" | "중립" | string
  evidence: string
  confidence: "높음" | "중간" | "낮음" | string
}

// v6.1 서술형 인사이트 + 관련 객관식 문항 평균 (평균·일치 여부는 n8n 코드가 계산)
export type InsightScore = {
  insight: string
  polarity: "강점" | "개선점" | "중립" | string
  evidence: string
  related_questions: { id: string; field: string; factor: string; content: string; avg: number | null }[]
  related_avg: number | null
  alignment: "일치" | "불일치" | "애매" | "참고" | "관련 문항 없음" | string
}

export type EvalAnalysisResult = {
  employee_id: string
  evaluation_type: string
  evaluation_period: string
  evaluator_id: string
  data_status: "정상" | "검토 필요" | "입력 오류" | string
  score_summary: {
    provided_score: number | null
    maximum_score_of_provided_items: number | null
    provided_item_count: number
    missing_items: string[]
    field_scores?: Record<string, { score: number; max: number }>
    score_interpretation: string
  }
  self_vs_peer_comparison?: {
    similarity_level: string
    common_points: string[]
    discrepancies: string[]
    note?: string
  }
  keyword_analysis: KeywordItem[]
  insight_scores?: InsightScore[]
  strengths: string[]
  improvement_areas: string[]
  conflicting_evidence: string[]
  interview_questions: string[]
  human_review_required: string[]
  limitations: string[]
}

export type InterviewSummaryReport = {
  summary: string
  agreed_strengths: string[]
  agreed_improvements: string[]
  action_items: string[]
  employee_feedback: string[]
  follow_up_needed: string[]
  limitations: string[]
}

export type EmployeeAxRecord = {
  employeeNo: string
  stage: InterviewStage
  analyzedAt?: string
  savedSheet?: string
  analysis?: EvalAnalysisResult
  checkedQuestions?: number[]
  interviewDate?: string
  interviewNotes?: string
  interviewSavedAt?: string
  interviewReport?: InterviewSummaryReport
}

export type CandidateEvalPayload = {
  employeeNo: string
  name: string
  department: string
  position: string
  role: Person["role"]
  evaluationPeriod: string
  evaluatorId: string
  questions: ObjectiveQuestionScore[]
  selfComments: string
  evaluatorComments: string
}

// 팀원 평가표 객관식 문항별 평균 (팀장·임원 평가만, 1~5). 응답이 없으면 avg null, count 0
export type ObjectiveQuestionScore = {
  id: string
  field: string
  factor: string
  points: number
  content: string
  avg: number | null
  count: number
}

const STORAGE_KEY = "daeyang_interview_ax_records_v1"

export function loadStoredRecords(cycleKey: string): Record<string, EmployeeAxRecord> {
  try {
    const raw = localStorage.getItem(`${STORAGE_KEY}:${cycleKey}`)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === "object" ? parsed : {}
  } catch {
    return {}
  }
}

export function saveStoredRecords(cycleKey: string, records: Record<string, EmployeeAxRecord>) {
  try {
    localStorage.setItem(`${STORAGE_KEY}:${cycleKey}`, JSON.stringify(records))
  } catch {
    // ignore quota errors
  }
}

// Supabase 실제 데이터 또는 역할 미리보기 데이터 로드
export async function loadInterviewAxCandidates(): Promise<{
  mode: "server" | "fake"
  cycleKey: string
  cycleName: string
  candidates: CandidateEvalPayload[]
}> {
  const admin = await isAdminSession()
  if (admin && supabase) {
    const cycle: AdminCycle | null = await loadCurrentCycle()
    if (cycle) {
      const scoreData: ScoreData = await loadScoreData(cycle)
      // 팀원 평가표 객관식 문항 (문항 문장 포함)
      const { data: questionRows } = await supabase
        .from("questions")
        .select("id, field, factor, factor_points, content, sort_order")
        .eq("cycle_id", cycle.id)
        .eq("question_set", "member")
        .eq("type", "choice")
        .order("sort_order")
      const memberChoice = (questionRows ?? []) as {
        id: number
        field: string
        factor: string
        factor_points: number
        content: string
      }[]

      // 서술형 답안(essay)도 함께 조회
      const { data: essayRows } = await supabase
        .from("answers")
        .select("case_id, essay, questions!inner(cycle_id, type)")
        .eq("questions.cycle_id", cycle.id)
        .eq("questions.type", "essay")

      const essayByCase = new Map<number, string[]>()
      for (const row of essayRows ?? []) {
        const text = String((row as { essay?: string | null }).essay ?? "").trim()
        if (!text) continue
        const cid = (row as { case_id: number }).case_id
        const list = essayByCase.get(cid) ?? []
        list.push(text)
        essayByCase.set(cid, list)
      }

      const members = scoreData.people.filter((p) => p.status === "active" && p.role === "member")

      const candidates: CandidateEvalPayload[] = members.map((person) => {
        const personCases = scoreData.answerData.cases.filter((c) => c.targetNo === person.employeeNo)
        const selfCase = personCases.find((c) => c.stage === "self")
        const peerCases = personCases.filter((c) => c.stage !== "self")
        // 점수는 팀장·임원 평가만 평균 낸다 (자기평가 점수 제외)
        const scoreCaseIds = new Set(
          personCases.filter((c) => c.stage === "leader" || c.stage === "executive").map((c) => c.id),
        )
        const scoreBuckets = new Map<number, number[]>()
        for (const a of scoreData.answerData.answers) {
          if (!scoreCaseIds.has(a.caseId) || a.score === null) continue
          const arr = scoreBuckets.get(a.questionId) ?? []
          arr.push(a.score)
          scoreBuckets.set(a.questionId, arr)
        }
        const questions: ObjectiveQuestionScore[] = memberChoice.map((q) => {
          const vals = scoreBuckets.get(q.id) ?? []
          return {
            id: String(q.id),
            field: q.field,
            factor: q.factor,
            points: Number(q.factor_points),
            content: q.content,
            avg: vals.length > 0 ? Math.round((vals.reduce((s, v) => s + v, 0) / vals.length) * 10) / 10 : null,
            count: vals.length,
          }
        })

        const selfParts: string[] = []
        if (selfCase) {
          selfParts.push(...(essayByCase.get(selfCase.id) ?? []))
        }
        const selfOp = scoreData.opinions.find((o) => o.targetNo === person.employeeNo && o.stage === "self")
        if (selfOp?.opinion) selfParts.push(selfOp.opinion)

        const peerParts: string[] = []
        for (const c of peerCases) {
          peerParts.push(...(essayByCase.get(c.id) ?? []))
        }
        for (const op of scoreData.opinions.filter((o) => o.targetNo === person.employeeNo && o.stage !== "self")) {
          if (op.opinion) peerParts.push(op.opinion)
        }

        return {
          employeeNo: person.employeeNo,
          name: person.name,
          department: person.department,
          position: person.position,
          role: person.role,
          evaluationPeriod: cycle.name,
          evaluatorId: peerCases[0]?.evaluatorNo ?? "EVAL-ADMIN",
          questions,
          selfComments: selfParts.join("\n").trim(),
          evaluatorComments: peerParts.join("\n").trim(),
        }
      })

      return {
        mode: "server",
        cycleKey: `cycle-${cycle.id}`,
        cycleName: cycle.name,
        candidates,
      }
    }
  }

  // 역할 미리보기(데모) 모드
  const demoSelfSamples = [
    "고객 문의에 빠르게 대응하고 설비 점검표를 체계적으로 정리했습니다. 다만 일정이 급하게 바뀔 때 팀 내 공유가 늦어진 점은 개선하고 싶습니다.",
    "신규 업무 프로세스를 빠르게 익혀 데이터 정확도를 높였습니다. 협업 과정에서 우선순위 조율은 더 보완이 필요합니다.",
    "맡은 생산·품질 업무를 성실히 수행했고 동료들의 요청에도 적극 협조했습니다.",
  ]

  // 가짜 데이터(Person)에는 status가 없다 — 모두 재직자로 본다
  const members = fakePeople.filter((p) => p.role === "member")
  const demoChoice = fakeQuestions.filter((q) => q.questionSet === "member" && q.type === "choice")
  const candidates: CandidateEvalPayload[] = members.map((person, idx) => {
    const ops = fakeOpinionsOf(person.employeeNo, person.role)
    const evaluatorComments = ops.map((o) => o.opinion).join(" ")
    const selfComments = demoSelfSamples[idx % demoSelfSamples.length]
    return {
      employeeNo: person.employeeNo,
      name: person.name,
      department: person.department,
      position: person.position,
      role: person.role,
      evaluationPeriod: "2026 상반기 (미리보기)",
      evaluatorId: "EVAL-DEMO-01",
      // 미리보기용 가짜 평균 (3~5점, 사람마다 조금씩 다르게)
      questions: demoChoice.map((q) => ({
        id: String(q.id),
        field: q.field,
        factor: q.factor,
        points: q.factorPoints,
        content: q.content,
        avg: 3 + ((idx + q.id) % 3),
        count: 2,
      })),
      selfComments,
      evaluatorComments,
    }
  })

  return {
    mode: "fake",
    cycleKey: "demo-preview",
    cycleName: "2026 상반기 (미리보기)",
    candidates,
  }
}

// AI 응답이 오래 걸릴 수 있어 2분까지 기다린다
const N8N_TIMEOUT_MS = 120_000

// n8n Webhook에 JSON POST — 연결 실패·시간 초과·HTTP 에러를 알아보기 쉬운 문구로 바꾼다
async function postToN8n(webhookUrl: string, payload: unknown, failLabel: string) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), N8N_TIMEOUT_MS)
  let res: Response
  try {
    res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
  } catch {
    if (controller.signal.aborted) {
      throw new Error(`${failLabel}: AI 분석 서버 응답이 ${N8N_TIMEOUT_MS / 1000}초 안에 오지 않았습니다.`)
    }
    throw new Error(`${failLabel}: AI 분석 서버에 연결하지 못했습니다. (n8n 워크플로우 게시·CORS 설정 확인)`)
  } finally {
    clearTimeout(timer)
  }

  if (!res.ok) {
    let detail = ""
    try {
      const text = await res.text()
      try {
        const json = JSON.parse(text)
        detail = String(json?.message ?? "")
      } catch {
        detail = ""
      }
    } catch {
      detail = ""
    }
    throw new Error(`${failLabel} (HTTP ${res.status})${detail ? `: ${detail}` : ""}`)
  }

  try {
    return await res.json()
  } catch {
    throw new Error(`${failLabel}: 응답이 JSON 형식이 아닙니다.`)
  }
}

// n8n Webhook 호출 — 줄기 A: 평가 분석 및 맞춤 면담 질문 생성
export async function requestEvaluationAnalysis(
  candidate: CandidateEvalPayload,
  webhookUrl = DEFAULT_N8N_WEBHOOK_URL,
): Promise<{
  ok: boolean
  saved_sheet: string
  interview_stage: InterviewStage
  created_at: string
  result: EvalAnalysisResult
}> {
  const payload = {
    mode: "evaluation",
    employee_id: candidate.employeeNo,
    employee_name: candidate.name,
    evaluation_type: "팀원 평가",
    evaluation_period: candidate.evaluationPeriod,
    evaluator_id: candidate.evaluatorId,
    questions: candidate.questions,
    self_comments: candidate.selfComments,
    evaluator_comments: candidate.evaluatorComments,
    comments: "",
  }

  const data = await postToN8n(webhookUrl, payload, "n8n 요청 실패")
  if (!data || !data.result) {
    throw new Error("n8n 응답 형식이 올바르지 않습니다.")
  }
  return data
}

// n8n Webhook 호출 — 줄기 B: 면담 후 기록 → 요약 리포트 생성
export async function requestInterviewSummary(
  params: {
    employeeNo: string
    employeeName: string
    evaluationPeriod: string
    interviewerId: string
    interviewDate: string
    interviewNotes: string
    previousAnalysis?: EvalAnalysisResult
  },
  webhookUrl = DEFAULT_N8N_WEBHOOK_URL,
): Promise<{
  ok: boolean
  saved_sheet: string
  interview_stage: InterviewStage
  created_at: string
  report: InterviewSummaryReport
}> {
  const payload = {
    mode: "interview_log",
    employee_id: params.employeeNo,
    employee_name: params.employeeName,
    evaluation_period: params.evaluationPeriod,
    interviewer_id: params.interviewerId,
    interview_date: params.interviewDate,
    interview_notes: params.interviewNotes,
    previous_analysis: params.previousAnalysis ?? null,
  }

  const data = await postToN8n(webhookUrl, payload, "n8n 면담 요약 요청 실패")
  if (!data || !data.report) {
    throw new Error("n8n 면담 요약 응답 형식이 올바르지 않습니다.")
  }
  return data
}

// 업로드된 면담 기록 파일(.xlsx / .csv / .txt)을 텍스트로 변환
export async function parseInterviewFileToText(file: File): Promise<string> {
  const lower = file.name.toLowerCase()
  if (lower.endsWith(".txt") || lower.endsWith(".md") || lower.endsWith(".csv")) {
    return (await file.text()).trim()
  }
  const buf = await file.arrayBuffer()
  const wb = XLSX.read(buf, { type: "array" })
  const lines: string[] = []
  for (const sheetName of wb.SheetNames) {
    const sheet = wb.Sheets[sheetName]
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "" })
    if (rows.length === 0) continue
    lines.push(`[시트: ${sheetName}]`)
    for (const row of rows) {
      const pairs = Object.entries(row)
        .filter(([, v]) => String(v ?? "").trim().length > 0)
        .map(([k, v]) => `${k}: ${String(v).trim()}`)
      if (pairs.length > 0) lines.push(pairs.join(" | "))
    }
  }
  return lines.join("\n").trim()
}
