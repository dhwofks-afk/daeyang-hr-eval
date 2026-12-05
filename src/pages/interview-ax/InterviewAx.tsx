// 면담AX — 평가 분석(반려 후보·키워드·자기/타인 비교·추천 질문) + 면담 후 요약 리포트 통합 관리 화면
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react"
import {
  AlertTriangle,
  ArrowUp,
  Check,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Upload,
} from "lucide-react"
import {
  loadInterviewAxCandidates,
  loadStoredRecords,
  parseInterviewFileToText,
  requestEvaluationAnalysis,
  requestInterviewSummary,
  saveStoredRecords,
  type CandidateEvalPayload,
  type EvalAnalysisResult,
  type EmployeeAxRecord,
  type InterviewStage,
} from "./interview-ax-api"
import "./interview-ax.css"

type FilterKey = "전체" | InterviewStage
type DetailTab = "before" | "after"

const FILTERS: FilterKey[] = ["전체", "미분석", "검토필요", "면담 전", "면담 완료"]

// 면담 기록으로 올릴 수 있는 파일 (업로드 버튼·드래그 앤 드롭 공통)
const UPLOAD_ACCEPT = ".xlsx,.xls,.csv,.txt,.md"
const isAcceptedUpload = (fileName: string) =>
  UPLOAD_ACCEPT.split(",").some((ext) => fileName.toLowerCase().endsWith(ext))

// 화면에 보이는 이름. 내부 상태값(api의 InterviewStage)은 그대로 두고 표시만 바꾼다.
const FILTER_LABELS: Record<FilterKey, string> = {
  전체: "전체",
  미분석: "분석 전",
  검토필요: "검토 필요",
  "면담 전": "면담 전",
  "면담 완료": "면담 완료",
}

const stageBadgeClass = (stage: InterviewStage) => {
  if (stage === "면담 완료") return "ax-badge ax-badge--done"
  if (stage === "면담 전") return "ax-badge ax-badge--ready"
  if (stage === "검토필요") return "ax-badge ax-badge--warn"
  return "ax-badge ax-badge--pending"
}

// 인사이트 대조 결과 표시 이름. 예전에 저장된 "애매"도 "보류"로 보인다.
const alignmentLabel = (alignment: string) => (alignment === "애매" ? "보류" : alignment)

// 점수 요약 카드용 숫자: 받은 점수·만점·5점 평균·구분별 점수 (예전 결과는 구분별 점수 없음)
const round1 = (n: number) => Math.round(n * 10) / 10
function toScoreView(summary: EvalAnalysisResult["score_summary"] | undefined) {
  if (!summary || summary.provided_score === null || !summary.maximum_score_of_provided_items) return null
  const score = Number(summary.provided_score)
  const max = Number(summary.maximum_score_of_provided_items)
  const fields = Object.entries(summary.field_scores ?? {}).map(([name, f]) => ({
    name,
    score: round1(Number(f.score)),
    max: Number(f.max),
  }))
  return { score: round1(score), max, avg: round1((score / max) * 5), fields }
}

export default function InterviewAx() {
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [sourceMode, setSourceMode] = useState<"server" | "fake">("fake")
  const [cycleKey, setCycleKey] = useState("demo-preview")
  const [cycleName, setCycleName] = useState("")
  const [candidates, setCandidates] = useState<CandidateEvalPayload[]>([])
  const [records, setRecords] = useState<Record<string, EmployeeAxRecord>>({})

  const [selectedNo, setSelectedNo] = useState<string>("")
  const [filter, setFilter] = useState<FilterKey>("전체")
  const [search, setSearch] = useState("")
  const [activeTab, setActiveTab] = useState<DetailTab>("before")

  const [analyzingNo, setAnalyzingNo] = useState<string | null>(null)
  const [analyzeFailedNo, setAnalyzeFailedNo] = useState<string | null>(null)
  const [batchProgress, setBatchProgress] = useState<{ current: number; total: number } | null>(null)
  const [summarizing, setSummarizing] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionNotice, setActionNotice] = useState<string | null>(null)

  const [interviewDate, setInterviewDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [notesDraft, setNotesDraft] = useState("")
  const [dragOver, setDragOver] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLElement | null>(null)
  const detailRef = useRef<HTMLElement | null>(null)
  const scrollToDetailRef = useRef(false)

  // 모바일(960px 이하) 여부: 직원 선택 시 상세로 자동 스크롤할지 판단
  const isNarrow = () => window.matchMedia("(max-width: 960px)").matches

  const handleSelectPerson = (employeeNo: string) => {
    if (!isNarrow()) {
      setSelectedNo(employeeNo)
      return
    }
    if (employeeNo === selectedNo) {
      // 이미 선택된 직원을 다시 누른 경우: 바로 스크롤
      detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
      return
    }
    scrollToDetailRef.current = true
    setSelectedNo(employeeNo)
  }

  const scrollToList = () => {
    listRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
  }

  // 직원을 눌렀을 때만(처음 자동 선택 제외) 상세 영역으로 스크롤
  useEffect(() => {
    if (!scrollToDetailRef.current) return
    scrollToDetailRef.current = false
    detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
  }, [selectedNo])

  useEffect(() => {
    let active = true
    ;(async () => {
      try {
        setLoading(true)
        const data = await loadInterviewAxCandidates()
        if (!active) return
        setSourceMode(data.mode)
        setCycleKey(data.cycleKey)
        setCycleName(data.cycleName)
        setCandidates(data.candidates)
        const stored = loadStoredRecords(data.cycleKey)
        setRecords(stored)
        if (data.candidates.length > 0) {
          setSelectedNo(data.candidates[0].employeeNo)
        }
      } catch (err) {
        if (active) setLoadError(err instanceof Error ? err.message : String(err))
      } finally {
        if (active) setLoading(false)
      }
    })()
    return () => {
      active = false
    }
  }, [])

  const updateRecord = (employeeNo: string, updater: (prev: EmployeeAxRecord) => EmployeeAxRecord) => {
    setRecords((prev) => {
      const current: EmployeeAxRecord = prev[employeeNo] ?? { employeeNo, stage: "미분석" }
      const next = { ...prev, [employeeNo]: updater(current) }
      saveStoredRecords(cycleKey, next)
      return next
    })
  }

  const stageOf = (employeeNo: string): InterviewStage => records[employeeNo]?.stage ?? "미분석"

  const counts = useMemo(() => {
    const map: Record<FilterKey, number> = {
      전체: candidates.length,
      검토필요: 0,
      "면담 전": 0,
      "면담 완료": 0,
      미분석: 0,
    }
    for (const c of candidates) {
      map[stageOf(c.employeeNo)] += 1
    }
    return map
  }, [candidates, records])

  const filteredCandidates = useMemo(() => {
    const q = search.trim().toLowerCase()
    return candidates.filter((c) => {
      if (filter !== "전체" && stageOf(c.employeeNo) !== filter) return false
      if (!q) return true
      return (
        c.name.toLowerCase().includes(q) ||
        c.employeeNo.toLowerCase().includes(q) ||
        c.department.toLowerCase().includes(q)
      )
    })
  }, [candidates, records, filter, search])

  const selectedCandidate = useMemo(
    () => candidates.find((c) => c.employeeNo === selectedNo) ?? null,
    [candidates, selectedNo],
  )
  const selectedRecord: EmployeeAxRecord | null = selectedCandidate
    ? (records[selectedCandidate.employeeNo] ?? { employeeNo: selectedCandidate.employeeNo, stage: "미분석" })
    : null

  useEffect(() => {
    if (!selectedCandidate) return
    const rec = records[selectedCandidate.employeeNo]
    setNotesDraft(rec?.interviewNotes ?? "")
    setInterviewDate(rec?.interviewDate ?? new Date().toISOString().slice(0, 10))
    setActionError(null)
    setActionNotice(null)
  }, [selectedCandidate?.employeeNo])

  // 단건 AI 평가 분석 실행
  const handleAnalyzeOne = async (candidate: CandidateEvalPayload) => {
    setActionError(null)
    setActionNotice(null)
    setAnalyzeFailedNo(null)
    setAnalyzingNo(candidate.employeeNo)
    try {
      const res = await requestEvaluationAnalysis(candidate)
      updateRecord(candidate.employeeNo, (prev) => ({
        ...prev,
        stage: prev.interviewReport ? "면담 완료" : res.interview_stage,
        analyzedAt: res.created_at,
        savedSheet: res.saved_sheet,
        analysis: res.result,
      }))
      setActionNotice(`${candidate.name} (${candidate.employeeNo}) 분석 완료 → '${res.saved_sheet}' 시트 저장됨`)
    } catch (err) {
      // 화면에는 쉬운 안내만, 오류 원문은 콘솔에 남긴다
      console.error("AI 평가 분석 실패", err)
      setAnalyzeFailedNo(candidate.employeeNo)
    } finally {
      setAnalyzingNo(null)
    }
  }

  // 미분석 대상자 일괄 분석
  const handleAnalyzeAllUnprocessed = async () => {
    const targets = candidates.filter((c) => stageOf(c.employeeNo) === "미분석")
    if (targets.length === 0) {
      setActionNotice("분석 전 대상자가 없습니다.")
      return
    }
    setActionError(null)
    setActionNotice(null)
    setBatchProgress({ current: 0, total: targets.length })
    let okCount = 0
    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i]
      setBatchProgress({ current: i + 1, total: targets.length })
      setAnalyzingNo(target.employeeNo)
      try {
        const res = await requestEvaluationAnalysis(target)
        updateRecord(target.employeeNo, (prev) => ({
          ...prev,
          stage: prev.interviewReport ? "면담 완료" : res.interview_stage,
          analyzedAt: res.created_at,
          savedSheet: res.saved_sheet,
          analysis: res.result,
        }))
        okCount += 1
      } catch (err) {
        setActionError(`${target.name} 분석 중 오류: ${err instanceof Error ? err.message : String(err)}`)
      }
      if (i < targets.length - 1) {
        await new Promise((r) => setTimeout(r, 800))
      }
    }
    setAnalyzingNo(null)
    setBatchProgress(null)
    setActionNotice(`일괄 분석 완료 (${okCount} / ${targets.length}명 처리)`)
  }

  // 면담 질문 체크 토글
  const handleToggleQuestion = (idx: number) => {
    if (!selectedCandidate) return
    updateRecord(selectedCandidate.employeeNo, (prev) => {
      const set = new Set(prev.checkedQuestions ?? [])
      if (set.has(idx)) set.delete(idx)
      else set.add(idx)
      return { ...prev, checkedQuestions: Array.from(set).sort((a, b) => a - b) }
    })
  }

  // 면담 기록 파일 업로드(.xlsx / .csv / .txt)
  const handleFileUpload = async (file: File | null) => {
    if (!file) return
    setActionError(null)
    try {
      const text = await parseInterviewFileToText(file)
      if (!text) {
        setActionError("업로드한 파일에서 텍스트를 읽지 못했습니다.")
        return
      }
      setNotesDraft((prev) => (prev.trim() ? `${prev.trim()}\n\n${text}` : text))
      setActionNotice(`'${file.name}' 내용을 면담 기록 입력창에 불러왔습니다.`)
    } catch (err) {
      setActionError(`파일 읽기 오류: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // 입력칸에 파일을 끌어다 놓으면 업로드 버튼과 같은 handleFileUpload로 읽는다 (첫 번째 파일만)
  const handleDropFile = (e: DragEvent<HTMLTextAreaElement>) => {
    setDragOver(false)
    const file = e.dataTransfer.files?.[0]
    if (!file) return
    e.preventDefault()
    if (!isAcceptedUpload(file.name)) {
      setActionNotice(null)
      setActionError("엑셀이나 텍스트 파일만 올릴 수 있어요.")
      return
    }
    void handleFileUpload(file)
  }

  // 면담 후 요약 리포트 생성
  const handleGenerateSummary = async () => {
    if (!selectedCandidate) return
    if (notesDraft.trim().length < 5) {
      setActionError("면담 기록을 5자 이상 입력하거나 파일로 업로드해 주세요.")
      return
    }
    setActionError(null)
    setActionNotice(null)
    setSummarizing(true)
    try {
      const res = await requestInterviewSummary({
        employeeNo: selectedCandidate.employeeNo,
        employeeName: selectedCandidate.name,
        evaluationPeriod: selectedCandidate.evaluationPeriod,
        interviewerId: "ADMIN",
        interviewDate,
        interviewNotes: notesDraft.trim(),
        previousAnalysis: selectedRecord?.analysis,
      })
      updateRecord(selectedCandidate.employeeNo, (prev) => ({
        ...prev,
        stage: "면담 완료",
        interviewDate,
        interviewNotes: notesDraft.trim(),
        interviewSavedAt: res.created_at,
        interviewReport: res.report,
      }))
      setActionNotice(`${selectedCandidate.name} 면담 요약 리포트 생성 완료 → '면담결과' 시트 저장됨`)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setSummarizing(false)
    }
  }

  if (loading) {
    return (
      <div className="ax-page ax-loading">
        <Loader2 className="ax-spin" size={24} />
        <span>면담AX 데이터를 불러오는 중입니다...</span>
      </div>
    )
  }

  if (loadError) {
    return (
      <div className="ax-page">
        <div className="ax-alert ax-alert--danger">
          <AlertTriangle size={18} />
          <span>데이터를 불러오지 못했습니다: {loadError}</span>
        </div>
      </div>
    )
  }

  const analysis = selectedRecord?.analysis
  const report = selectedRecord?.interviewReport
  const cmp = analysis?.self_vs_peer_comparison
  const scoreView = toScoreView(analysis?.score_summary)

  return (
    <div className="ax-page">
      {/* 상단 요약 바 */}
      <header className="ax-header">
        <div className="detail-heading">
          <div className="detail-heading-icon">
            <Sparkles size={30} strokeWidth={1.8} />
          </div>
          <div>
            <div className="detail-area">관리자 영역</div>
            <div className="detail-title" role="heading" aria-level={1}>
              면담AX
            </div>
            <p>팀원 평가 자동 분석부터 면담 후 요약 리포트까지 한 화면에서 관리합니다.</p>
            <div className="ax-chip-row">
              <span className="detail-status ax-cycle-chip">{cycleName}</span>
              {sourceMode === "fake" && <span className="detail-status pending">역할 미리보기 모드</span>}
            </div>
          </div>
        </div>

        <div className="ax-header-actions">
          <button
            type="button"
            className="ax-btn ax-btn--primary"
            disabled={batchProgress !== null || analyzingNo !== null || counts["미분석"] === 0}
            onClick={handleAnalyzeAllUnprocessed}
          >
            {batchProgress ? (
              <>
                <Loader2 className="ax-spin" size={16} />
                일괄 분석 중 ({batchProgress.current}/{batchProgress.total})
              </>
            ) : (
              <>
                <Sparkles size={16} />
                전체 AI 분석 ({counts["미분석"]}명)
              </>
            )}
          </button>
        </div>
      </header>

      {/* 상태 요약 카드 */}
      <section className="ax-kpi-row">
        {FILTERS.map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            className={`ax-kpi-card ${filter === key ? "ax-kpi-card--active" : ""}`}
            onClick={() => setFilter(key)}
          >
            <span className="ax-kpi-label">
              {FILTER_LABELS[key]}
              {filter === key && <Check className="ax-kpi-check" size={17} aria-hidden="true" />}
            </span>
            <strong className="ax-kpi-value">{counts[key]}명</strong>
          </button>
        ))}
      </section>

      {actionError && (
        <div className="ax-alert ax-alert--danger">
          <AlertTriangle size={19} />
          <span>{actionError}</span>
        </div>
      )}
      {actionNotice && (
        <div className="ax-alert ax-alert--success">
          <CheckCircle2 size={19} />
          <span>{actionNotice}</span>
        </div>
      )}

      {/* 메인 2단 레이아웃 */}
      <div className="ax-layout">
        {/* 좌측: 대상자 목록 */}
        <aside className="ax-list-panel" ref={listRef}>
          <div className="ax-search-box">
            <Search size={19} />
            <input
              type="text"
              placeholder="이름, 사번, 부서 검색"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <div className="ax-list">
            {filteredCandidates.length === 0 ? (
              <div className="ax-empty-list">해당 조건의 팀원이 없습니다.</div>
            ) : (
              filteredCandidates.map((c) => {
                const st = stageOf(c.employeeNo)
                const isSelected = c.employeeNo === selectedNo
                const isBusy = analyzingNo === c.employeeNo
                return (
                  <button
                    key={c.employeeNo}
                    type="button"
                    className={`ax-person-item ${isSelected ? "ax-person-item--active" : ""}`}
                    onClick={() => handleSelectPerson(c.employeeNo)}
                  >
                    <div className="ax-person-main">
                      <strong>{c.name}</strong>
                      <span className="ax-person-meta">
                        {c.department} · {c.position} · {c.employeeNo}
                      </span>
                    </div>
                    <div className="ax-person-right">
                      {isBusy ? (
                        <span className="ax-badge ax-badge--busy">
                          <Loader2 className="ax-spin" size={16} /> 분석 중
                        </span>
                      ) : (
                        <span className={stageBadgeClass(st)}>{FILTER_LABELS[st]}</span>
                      )}
                    </div>
                  </button>
                )
              })
            )}
          </div>
        </aside>

        {/* 우측: 상세 워크스페이스 */}
        <main className="ax-detail-panel" ref={detailRef}>
          {!selectedCandidate ? (
            <div className="ax-empty-detail">좌측에서 면담 대상자를 선택해 주세요.</div>
          ) : (
            <>
              {/* 모바일 전용: 목록으로 돌아가기 */}
              <button type="button" className="ax-back-btn" onClick={scrollToList}>
                <ArrowUp size={16} /> 목록으로
              </button>

              {/* 직원 헤더 */}
              <div className="ax-detail-head">
                <div>
                  <div className="ax-detail-title">
                    <h2 className="detail-content-title">{selectedCandidate.name}</h2>
                    <span className="ax-detail-sub">
                      {selectedCandidate.department} · {selectedCandidate.position} · 사번 {selectedCandidate.employeeNo}
                    </span>
                    <span className={stageBadgeClass(stageOf(selectedCandidate.employeeNo))}>
                      {FILTER_LABELS[stageOf(selectedCandidate.employeeNo)]}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  className="ax-btn ax-btn--secondary"
                  disabled={analyzingNo !== null || batchProgress !== null}
                  onClick={() => handleAnalyzeOne(selectedCandidate)}
                >
                  {analyzingNo === selectedCandidate.employeeNo ? (
                    <>
                      <Loader2 className="ax-spin" size={18} /> 분석 중...
                    </>
                  ) : analysis ? (
                    <>
                      <RefreshCw size={18} /> AI 재분석
                    </>
                  ) : (
                    <>
                      <Play size={18} /> AI 평가 분석 실행
                    </>
                  )}
                </button>
              </div>

              {analyzeFailedNo === selectedCandidate.employeeNo && (
                <div className="ax-alert ax-alert--danger" role="alert">
                  <AlertTriangle size={19} />
                  <span>분석에 실패했어요. 잠시 후 다시 시도해주세요.</span>
                </div>
              )}

              {/* 탭 전환 */}
              <div>
                <div className="ax-tabs" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "before"}
                    className={`ax-tab ${activeTab === "before" ? "ax-tab--active" : ""}`}
                    onClick={() => setActiveTab("before")}
                  >
                    <Sparkles size={18} />
                    면담 전·중
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "after"}
                    className={`ax-tab ${activeTab === "after" ? "ax-tab--active" : ""}`}
                    onClick={() => setActiveTab("after")}
                  >
                    <FileText size={18} />
                    면담 후
                  </button>
                </div>
                <p className="ax-tab-desc">
                  {activeTab === "before" ? "분석 요약 · 추천 질문" : "기록 업로드 · 요약 리포트"}
                </p>
              </div>

              {/* 탭 1: 면담 전·중 */}
              {activeTab === "before" && (
                <div className="ax-tab-body">
                  {!analysis ? (
                    <div className="ax-empty-box">
                      <p>아직 AI 평가 분석이 실행되지 않았습니다.</p>
                      <p className="ax-muted">
                        위의 <strong>[AI 평가 분석 실행]</strong> 버튼을 누르면 자기평가·타인평가 서술과 점수를 바탕으로
                        요약, 반려 후보 여부, 맞춤 면담 질문을 자동으로 만듭니다.
                      </p>
                    </div>
                  ) : (
                    <>
                      {/* 반려 후보(검토필요) 경고 배너 */}
                      {(analysis.data_status !== "정상" || analysis.human_review_required.length > 0) && (
                        <div className="ax-review-banner">
                          <div className="ax-review-banner-title">
                            <AlertTriangle size={18} />
                            <strong>검토 필요 (반려·보완 후보) — 관리자 확인 필요</strong>
                          </div>
                          <ul>
                            {analysis.human_review_required.map((reason, i) => (
                              <li key={i}>{reason}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {/* 점수 요약 — 팀장·임원이 준 객관식 점수 (최종 점수 아님) */}
                      <div className="ax-card">
                        <h3>팀장·임원 평가 점수 (객관식)</h3>
                        {scoreView ? (
                          <>
                            <p className="ax-score-total">
                              <strong>{scoreView.score}</strong> / {scoreView.max}점
                              <span className="ax-score-avg">평균 {scoreView.avg.toFixed(1)} / 5</span>
                            </p>
                            {scoreView.fields.length > 0 && (
                              <ul className="ax-score-fields">
                                {scoreView.fields.map((f) => (
                                  <li key={f.name}>
                                    <span className="ax-score-field-name">{f.name}</span>
                                    <span className="ax-score-field-num">
                                      {f.score} / {f.max}
                                    </span>
                                    <span className="ax-score-bar" aria-hidden="true">
                                      <span style={{ width: `${f.max > 0 ? Math.min(100, (f.score / f.max) * 100) : 0}%` }} />
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </>
                        ) : (
                          <p className="ax-muted">객관식 점수가 없습니다.</p>
                        )}
                        <p className="ax-muted">
                          팀장·임원 평균 · 업무성과(서술형)는 점수에 넣지 않음
                          {analysis.score_summary.missing_items.length > 0
                            ? ` · 응답 없는 문항 ${analysis.score_summary.missing_items.length}개`
                            : ""}
                          {selectedRecord?.savedSheet ? ` · 저장 시트: ${selectedRecord.savedSheet}` : ""}
                        </p>
                      </div>

                      {/* 자기평가 vs 타인평가 비교 */}
                      {cmp && (
                        <div className="ax-card">
                          <div className="ax-card-head">
                            <h3>자기평가 vs 타인평가 비교</h3>
                            <span className="ax-sim-badge">유사도: {cmp.similarity_level}</span>
                          </div>
                          {cmp.similarity_level === "비교 불가" ? (
                            <p className="ax-muted">{cmp.note || "단일 서술형 입력으로 상호 비교 불가"}</p>
                          ) : (
                            <div className="ax-two-col">
                              <div>
                                <h4>공통 인식</h4>
                                {cmp.common_points.length > 0 ? (
                                  <ul className="ax-ul">
                                    {cmp.common_points.map((p, i) => (
                                      <li key={i}>{p}</li>
                                    ))}
                                  </ul>
                                ) : (
                                  <p className="ax-muted">없음</p>
                                )}
                              </div>
                              <div>
                                <h4>인식 차이 · 상충 지점</h4>
                                {cmp.discrepancies.length > 0 ? (
                                  <ul className="ax-ul ax-ul--warn">
                                    {cmp.discrepancies.map((d, i) => (
                                      <li key={i}>{d}</li>
                                    ))}
                                  </ul>
                                ) : (
                                  <p className="ax-muted">뚜렷한 상충 없음</p>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      {/* 키워드 분석 */}
                      <div className="ax-card">
                        <h3>핵심 키워드 분석</h3>
                        {analysis.keyword_analysis.length === 0 ? (
                          <p className="ax-muted">추출된 키워드가 없습니다.</p>
                        ) : (
                          <div className="ax-keywords">
                            {analysis.keyword_analysis.map((kw, i) => (
                              <div
                                key={i}
                                className={`ax-kw-chip ax-kw-chip--${
                                  kw.polarity === "강점"
                                    ? "pos"
                                    : kw.polarity === "개선점"
                                      ? "neg"
                                      : "neu"
                                }`}
                              >
                                <div className="ax-kw-top">
                                  <strong>{kw.keyword}</strong>
                                  <span>
                                    {kw.category} · {kw.polarity} · 신뢰도 {kw.confidence}
                                  </span>
                                </div>
                                <div className="ax-kw-ev">“{kw.evidence}”</div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* 인사이트별 관련 문항 점수 (서술형은 점수화하지 않고, 관련 객관식 평균만 대조) */}
                      <div className="ax-card">
                        <h3>인사이트별 관련 문항 점수</h3>
                        <p className="ax-muted">
                          서술형은 점수를 매기지 않습니다. 서술형에서 나온 내용을 관련 객관식 문항의 평균(팀장·임원, 5점 만점)과
                          비교합니다.
                        </p>
                        {(analysis.insight_scores ?? []).length === 0 ? (
                          <p className="ax-muted">추출된 인사이트가 없습니다.</p>
                        ) : (
                          <div className="ax-insights">
                            {(analysis.insight_scores ?? []).map((ins, i) => (
                              <div key={i} className="ax-insight">
                                <div className="ax-insight-head">
                                  <strong>{ins.insight}</strong>
                                  <span className="ax-insight-meta">{ins.polarity}</span>
                                  <span
                                    className={`ax-insight-badge ax-insight-badge--${
                                      ins.alignment === "일치"
                                        ? "ok"
                                        : ins.alignment === "불일치"
                                          ? "bad"
                                          : alignmentLabel(ins.alignment) === "보류"
                                            ? "warn"
                                            : "neu"
                                    }`}
                                  >
                                    {alignmentLabel(ins.alignment)}
                                  </span>
                                  <span className="ax-insight-avg">
                                    관련 평균 {ins.related_avg === null ? "없음" : `${ins.related_avg} / 5`}
                                  </span>
                                </div>
                                {ins.evidence && <div className="ax-kw-ev">“{ins.evidence}”</div>}
                                {ins.related_questions.length > 0 && (
                                  <ul className="ax-insight-qs">
                                    {ins.related_questions.map((q) => (
                                      <li key={q.id}>
                                        <span>
                                          [{q.factor}] {q.content}
                                        </span>
                                        <strong>{q.avg === null ? "응답 없음" : q.avg}</strong>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* 강점 / 개선 영역 */}
                      <div className="ax-two-col">
                        <div className="ax-card">
                          <h3>강점</h3>
                          {analysis.strengths.length > 0 ? (
                            <ul className="ax-ul">
                              {analysis.strengths.map((s, i) => (
                                <li key={i}>{s}</li>
                              ))}
                            </ul>
                          ) : (
                            <p className="ax-muted">없음</p>
                          )}
                        </div>
                        <div className="ax-card">
                          <h3>개선 영역</h3>
                          {analysis.improvement_areas.length > 0 ? (
                            <ul className="ax-ul">
                              {analysis.improvement_areas.map((s, i) => (
                                <li key={i}>{s}</li>
                              ))}
                            </ul>
                          ) : (
                            <p className="ax-muted">없음</p>
                          )}
                        </div>
                      </div>

                      {/* 점수-서술 불일치 */}
                      {analysis.conflicting_evidence.length > 0 && (
                        <div className="ax-card ax-card--warn">
                          <h3>점수-서술 불일치 확인</h3>
                          <ul className="ax-ul">
                            {analysis.conflicting_evidence.map((c, i) => (
                              <li key={i}>{c}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {/* 추천 면담 질문 가이드 */}
                      <div className="ax-card ax-card--highlight">
                        <div className="ax-card-head">
                          <h3>추천 면담 질문 가이드</h3>
                          <span className="ax-muted">면담 중 사용한 질문을 체크해 두세요</span>
                        </div>
                        {analysis.interview_questions.length === 0 ? (
                          <p className="ax-muted">생성된 질문이 없습니다.</p>
                        ) : (
                          <ul className="ax-question-list">
                            {analysis.interview_questions.map((q, i) => {
                              const checked = (selectedRecord?.checkedQuestions ?? []).includes(i)
                              return (
                                <li key={i} className={checked ? "ax-q-done" : ""}>
                                  <label>
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() => handleToggleQuestion(i)}
                                    />
                                    <span>{q}</span>
                                  </label>
                                </li>
                              )
                            })}
                          </ul>
                        )}
                      </div>

                    </>
                  )}
                </div>
              )}

              {/* 탭 2: 면담 후 */}
              {activeTab === "after" && (
                <div className="ax-tab-body">
                  <div className="ax-card">
                    <h3>면담 기록 입력</h3>

                    <div className="ax-form-row">
                      <label>
                        <span>면담 일자</span>
                        <input
                          type="date"
                          value={interviewDate}
                          onChange={(e) => setInterviewDate(e.target.value)}
                        />
                      </label>
                    </div>

                    <textarea
                      className={`ax-textarea ${dragOver ? "ax-textarea--drag" : ""}`}
                      rows={7}
                      aria-label="면담 기록"
                      placeholder="면담에서 나눈 주요 내용, 합의한 강점·개선 과제, 요청한 지원 사항을 적어주세요."
                      value={notesDraft}
                      onChange={(e) => setNotesDraft(e.target.value)}
                      onDragOver={(e) => {
                        if (!e.dataTransfer.types.includes("Files")) return
                        e.preventDefault()
                        e.dataTransfer.dropEffect = "copy"
                        setDragOver(true)
                      }}
                      onDragLeave={() => setDragOver(false)}
                      onDrop={handleDropFile}
                    />

                    <div className="ax-upload-row">
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept={UPLOAD_ACCEPT}
                        style={{ display: "none" }}
                        onChange={(e) => {
                          void handleFileUpload(e.target.files?.[0] ?? null)
                          e.target.value = ""
                        }}
                      />
                      <button
                        type="button"
                        className="ax-btn ax-btn--secondary"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <Upload size={18} /> 파일 업로드 (엑셀, 텍스트)
                      </button>
                    </div>

                    <div className="ax-form-actions">
                      <span className="ax-muted ax-save-hint">
                        <FileSpreadsheet size={17} aria-hidden="true" />
                        <span>
                          생성된 요약 리포트는 구글 시트 <strong>면담결과</strong> 탭에도 자동 저장됩니다.
                        </span>
                      </span>
                      <button
                        type="button"
                        className="ax-btn ax-btn--primary"
                        disabled={summarizing}
                        onClick={handleGenerateSummary}
                      >
                        {summarizing ? (
                          <>
                            <Loader2 className="ax-spin" size={16} /> 요약 리포트 생성 중...
                          </>
                        ) : (
                          <>
                            <Sparkles size={16} /> AI 면담 요약 리포트 생성
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  {/* 생성된 면담 요약 리포트 */}
                  {report && (
                    <div className="ax-card ax-card--report">
                      <div className="ax-card-head">
                        <h3>면담 결과 요약 리포트</h3>
                        <span className="ax-badge ax-badge--done">
                          면담 완료 · {selectedRecord?.interviewDate}
                        </span>
                      </div>

                      <div className="ax-report-summary">{report.summary}</div>

                      <div className="ax-two-col">
                        <div>
                          <h4>합의된 강점</h4>
                          <ul className="ax-ul">
                            {report.agreed_strengths.length > 0 ? (
                              report.agreed_strengths.map((v, i) => <li key={i}>{v}</li>)
                            ) : (
                              <li className="ax-muted">없음</li>
                            )}
                          </ul>
                        </div>
                        <div>
                          <h4>합의된 개선 과제</h4>
                          <ul className="ax-ul">
                            {report.agreed_improvements.length > 0 ? (
                              report.agreed_improvements.map((v, i) => <li key={i}>{v}</li>)
                            ) : (
                              <li className="ax-muted">없음</li>
                            )}
                          </ul>
                        </div>
                      </div>

                      <div className="ax-two-col" style={{ marginTop: 14 }}>
                        <div>
                          <h4>후속 조치 · 액션아이템</h4>
                          <ul className="ax-ul">
                            {report.action_items.length > 0 ? (
                              report.action_items.map((v, i) => <li key={i}>{v}</li>)
                            ) : (
                              <li className="ax-muted">없음</li>
                            )}
                          </ul>
                        </div>
                        <div>
                          <h4>직원 의견 · 애로사항</h4>
                          <ul className="ax-ul">
                            {report.employee_feedback.length > 0 ? (
                              report.employee_feedback.map((v, i) => <li key={i}>{v}</li>)
                            ) : (
                              <li className="ax-muted">없음</li>
                            )}
                          </ul>
                        </div>
                      </div>

                      {report.follow_up_needed.length > 0 && (
                        <div style={{ marginTop: 14 }}>
                          <h4>관리자 · HR 추가 확인 필요</h4>
                          <ul className="ax-ul ax-ul--warn">
                            {report.follow_up_needed.map((v, i) => (
                              <li key={i}>{v}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      <div className="ax-report-footer">
                        {report.limitations.map((l, i) => (
                          <div key={i}>• {l}</div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  )
}
