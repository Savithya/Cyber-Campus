"use client";
import { useState, useMemo, useEffect, useCallback, Fragment } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import {
  LayoutDashboard,
  ChartNoAxesCombined,
  Calculator,
  Users,
  Gamepad2,
  Download,
  Search,
  SlidersHorizontal,
  LogOut,
  Printer,
  ShieldCheck,
  ShieldAlert,
  Layers,
  AlertTriangle,
  CheckCircle2,
  ArrowRight,
  Compass,
  Mail,
  UserCheck,
  Database,
  History,
  FileText,
  Clock,
  ExternalLink,
  ChevronRight,
  Filter,
  RotateCcw,
  Check,
  X,
  Lock,
  ChevronDown,
  ChevronUp,
  Eye,
  CheckCircle,
  XCircle,
  AlertCircle,
  Calendar,
  Timer,
  Sparkles,
  ArrowUpRight,
  Trash2,
} from "lucide-react";
import { questions, sections } from "@/content/questionnaire";
import { missions, activeMissions } from "@/content/missions";
import { SCENARIO_STORIES } from "@/content/scenario-stories";
import {
  aggregateQuestion,
  filterSessions,
  describeFilters,
  colomboTime,
} from "@/lib/analytics";
import { downloadChart } from "@/lib/chart-download";
import { exportKinds, toCsv, type ExportKind } from "@/lib/csv";
import { scoreSummary, computeThreatMetrics } from "@/lib/scoring";
import { api } from "@/lib/client";
import type { Session, Filters, Question, Scenario, Attempt } from "@/lib/types";
import { PageHeading, ErrorBox } from "./ui";
import { GlobalResearchFilters } from "./global-research-filters";
import dynamic from "next/dynamic";
const StatisticalAnalysis = dynamic(() => import("./statistical-analysis"), { ssr: false });
const UserPrivacyDVSection = dynamic(() => import("./user-privacy-dv-section"), { ssr: false });
const AdminBarChart = dynamic(() => import("./admin-bar-chart"), {
  ssr: false,
  loading: () => (
    <div
      style={{ height: 220 }}
      className="w-full rounded-lg border border-dashed opacity-40"
    />
  ),
});

function parseAdminPathFromUrl(url: string, base: string): string[] {
  const pathname = url.split("?")[0];
  if (!pathname.startsWith(base)) return [];
  const rest = pathname.slice(base.length).replace(/^\/+|\/+$/g, "");
  return rest ? rest.split("/") : [];
}

function TabLink({
  href,
  onNavigate,
  onClick,
  children,
  ...rest
}: Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  href: string;
  onNavigate: (
    toHref: string,
    e: React.MouseEvent<HTMLAnchorElement>,
    extraClick?: React.MouseEventHandler<HTMLAnchorElement>,
  ) => void;
}) {
  return (
    <a href={href} onClick={(e) => onNavigate(href, e, onClick)} {...rest}>
      {children}
    </a>
  );
}

interface NavItemDef {
  id: string;
  label: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  badge?: "count" | string;
}

interface NavSectionDef {
  heading: string;
  items: NavItemDef[];
}

const navSections: NavSectionDef[] = [
  {
    heading: "Core Workspace",
    items: [
      { id: "history", label: "Submission History", icon: History },
      { id: "demographics", label: "Participant Demographics", icon: Users, badge: "Q1–Q4" },
    ],
  },
  {
    heading: "Analytics & Data",
    items: [
      { id: "performance", label: "Cyber Investigation Performance Analytics", icon: Gamepad2 },
      { id: "exports", label: "Data Export", icon: Download },
    ],
  },
];

const navs = navSections.flatMap((s) =>
  s.items.map((i) => [i.id, i.label, i.icon] as const),
);

const SCENARIO_TITLES: Record<string, string> = Object.fromEntries(
  SCENARIO_STORIES.map((s) => [s.id, s.fullTitle]),
);

const MISSION_META_BY_PREFIX: Record<
  string,
  { iv: string; missionCode: string; missionName: string }
> = {
  PH: { iv: "IV1", missionCode: "M01", missionName: "Phishing Investigation" },
  PT: { iv: "IV2", missionCode: "M02", missionName: "Pretexting Detection" },
  IM: { iv: "IV3", missionCode: "M03", missionName: "Impersonation Investigation" },
  SC: { iv: "IV4", missionCode: "M04", missionName: "Scam & Malicious Link Investigation" },
};

export interface ChallengeDefinition {
  id: string;
  iv: string;
  missionCode: string;
  missionName: string;
  title: string;
}

export const ALL_RESEARCH_CHALLENGES: ChallengeDefinition[] =
  SCENARIO_STORIES.map((s) => {
    const meta = MISSION_META_BY_PREFIX[s.id.slice(0, 2)] ?? {
      iv: "IV1",
      missionCode: "M01",
      missionName: "Phishing Investigation",
    };
    return {
      id: s.id,
      ...meta,
      title: s.fullTitle,
    };
  });

function getScenarioIv(id: string): string {
  if (id.startsWith("PH")) return "IV1";
  if (id.startsWith("PT")) return "IV2";
  if (id.startsWith("IM")) return "IV3";
  if (id.startsWith("SC")) return "IV4";
  return "IV1";
}

function formatDuration(startIso: string | null, endIso: string | null): string {
  if (!startIso) return "—";
  if (!endIso) return "In Progress";
  const start = new Date(startIso).getTime();
  const end = new Date(endIso).getTime();
  if (isNaN(start) || isNaN(end) || end < start) return "—";
  const diffSec = Math.floor((end - start) / 1000);
  const minutes = Math.floor(diffSec / 60);
  const seconds = diffSec % 60;
  if (minutes === 0) return `${seconds}s`;
  if (minutes < 60) return `${minutes}m ${seconds}s`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return `${hours}h ${remMinutes}m`;
}

export default function Admin({
  sessions,
  demo,
  path,
  scenarios = [],
}: {
  sessions: Session[];
  demo: boolean;
  path: string[];
  scenarios?: Scenario[];
}) {
  const router = useRouter();
  const base = demo ? "/demo" : "/admin",
    params = useSearchParams();
  const [filters, setFilters] = useState<Filters>(
      Object.fromEntries(params.entries()),
    ),
    [search, setSearch] = useState(""),
    [page, setPage] = useState(0),
    [error, setError] = useState(""),
    [resetting, setResetting] = useState(false);

  // Response audit table filters
  const [auditSearch, setAuditSearch] = useState(params.get("code") || "");
  const [auditIvFilter, setAuditIvFilter] = useState("all");
  const [auditSafetyFilter, setAuditSafetyFilter] = useState("all");
  const [auditPage, setAuditPage] = useState(0);

  // History table state & filters
  const [historyPage, setHistoryPage] = useState(0);
  const [historySearch, setHistorySearch] = useState("");
  const [historyStatusFilter, setHistoryStatusFilter] = useState("all");
  const [historyChallengeFilter, setHistoryChallengeFilter] = useState("all");
  const [expandedParticipantId, setExpandedParticipantId] = useState<string | null>(null);
  const [historyDetailTab, setHistoryDetailTab] = useState<"challenges" | "survey">("challenges");
  const [historyMissionFilter, setHistoryMissionFilter] = useState<string>("all");

  // Responses view modes
  const [auditViewMode, setAuditViewMode] = useState<"participants" | "table">("participants");
  const [auditCompletionFilter, setAuditCompletionFilter] = useState("all");
  const [auditParticipantPage, setAuditParticipantPage] = useState(0);
  const [expandedAuditParticipantId, setExpandedAuditParticipantId] = useState<string | null>(null);
  const [auditTableType, setAuditTableType] = useState<"survey" | "challenges">("survey");
  const [auditSurveyPage, setAuditSurveyPage] = useState(0);
  const [auditParticipantTab, setAuditParticipantTab] = useState<Record<string, "survey" | "challenges">>({});

  const [routePath, setRoutePath] = useState<string[]>(path);

  useEffect(() => {
    setRoutePath(parseAdminPathFromUrl(window.location.pathname, base));
  }, [path, base]);

  useEffect(() => {
    const syncPath = () => {
      setRoutePath(parseAdminPathFromUrl(window.location.pathname, base));
    };
    window.addEventListener("popstate", syncPath);
    return () => window.removeEventListener("popstate", syncPath);
  }, [base]);

  function navigateTab(
    toHref: string,
    e: React.MouseEvent<HTMLAnchorElement>,
    extraClick?: React.MouseEventHandler<HTMLAnchorElement>,
  ) {
    extraClick?.(e);
    if (
      e.defaultPrevented ||
      e.metaKey ||
      e.ctrlKey ||
      e.shiftKey ||
      e.altKey ||
      e.button !== 0
    ) {
      return;
    }
    e.preventDefault();
    window.history.pushState(null, "", toHref);
    setRoutePath(parseAdminPathFromUrl(toHref, base));
    window.scrollTo(0, 0);
  }

  // Real-time live sessions synchronized across client-side polling and SSR props
  const [liveSessions, setLiveSessions] = useState<Session[]>(() =>
    sessions.filter((s) => s.mode !== "practice")
  );
  const [liveRefreshing, setLiveRefreshing] = useState(false);
  const [justRefreshed, setJustRefreshed] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);

  useEffect(() => {
    if (!justRefreshed) return;
    const t = setTimeout(() => setJustRefreshed(false), 1800);
    return () => clearTimeout(t);
  }, [justRefreshed]);

  useEffect(() => {
    if (!showResetConfirm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !resetting) {
        setShowResetConfirm(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showResetConfirm, resetting]);

  useEffect(() => {
    setLiveSessions(sessions.filter((s) => s.mode !== "practice"));
  }, [sessions]);

  const fetchLatestWorkspaceData = useCallback(async () => {
    try {
      const endpoint = demo ? "demo/data" : "admin/data";
      const res = await api<{ sessions: Session[] }>(endpoint).catch(() => null);
      if (res?.sessions && Array.isArray(res.sessions)) {
        setLiveSessions(res.sessions.filter((s) => s.mode !== "practice"));
      }
    } catch {
      // fallback
    }
  }, [demo]);

  // Refresh workspace data on mount, every 5s polling, and on window focus.
  useEffect(() => {
    void fetchLatestWorkspaceData();
    const interval = setInterval(() => {
      void fetchLatestWorkspaceData();
    }, 5000);
    const handleFocus = () => {
      void fetchLatestWorkspaceData();
      router.refresh();
    };
    window.addEventListener("focus", handleFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", handleFocus);
    };
  }, [fetchLatestWorkspaceData, router]);

  // Exclude practice-only sessions from research dataset views
  const realSessions = useMemo(() => {
    return liveSessions.filter((s) => s.mode !== "practice");
  }, [liveSessions]);

  const rawActive = routePath[0] ?? "";
  const allowedTabs = new Set([
    "history",
    "exports",
    "demographics",
    "performance",
    "game-analytics",
  ]);
  const filtered = filterSessions(realSessions, filters),
    all = filterSessions(realSessions, filters, false),
    active = allowedTabs.has(rawActive) ? rawActive : "history";
  const selected = active === "questions" ? questions.find((q) => q.id === routePath[1]) : undefined,
    filterText = describeFilters(filters);

  const isThreatSection = [
    "threats",
    "iv-analysis",
    "phishing",
    "pretexting",
    "impersonation",
    "links-analysis",
    "links-mission",
  ].includes(active);

  const query = new URLSearchParams(
    Object.entries(filters).filter(([, v]) => v) as [string, string][],
  ).toString();

  const href = (p: string) => {
    const activeParams = Object.entries(filters).filter(([k, v]) => {
      if (!v) return false;
      if (p === "history" && k === "code") return false;
      return true;
    }) as [string, string][];
    const q = new URLSearchParams(activeParams).toString();
    return base + (p ? "/" + p : "") + (q ? "?" + q : "");
  };

  const submitted = all.filter(
    (s) =>
      s.status === "submitted_complete" || s.status === "submitted_with_missing",
  );
  const totalSubmissions = submitted.length;
  const uniqueParticipants = new Set(
    all.map((s) => s.participantId || s.code || s.id),
  ).size;

  const counts = {
    totalSubmissions,
    uniqueParticipants,
    complete: all.filter((s) => s.status === "submitted_complete").length,
    missing: all.filter((s) => s.status === "submitted_with_missing").length,
    drafts: all.filter((s) => s.status === "draft").length,
    games: filtered.filter((s) => s.attempts.length).length,
  };

  function change(key: string, value: string) {
    const next = { ...filters, [key]: value };
    setFilters(next);
    setPage(0);
    setHistoryPage(0);
    const q = new URLSearchParams(
      Object.entries(next).filter(([, v]) => v) as [string, string][],
    );
    history.replaceState(
      null,
      "",
      location.pathname + (q.size ? "?" + q.toString() : ""),
    );
  }

  const shown = questions.filter((q) =>
    (q.id + " " + q.text + " " + q.dimension)
      .toLowerCase()
      .includes(search.toLowerCase()),
  );

  const allAttempts = filtered.flatMap((s) => s.attempts),
    first = allAttempts.filter((a) => a.attemptNumber === 1),
    scores = filtered
      .filter((s) => s.attempts.length)
      .map((s) => scoreSummary(s.attempts).points);

  const [selectedIvId, setSelectedIvId] = useState<string>("IV1");
  const threatSummary = computeThreatMetrics(allAttempts);
  const highestThreat = threatSummary.highestThreat;

  // Aggregate daily submission trends
  const trendData = useMemo(() => {
    const dateMap: Record<string, number> = {};
    all.forEach((s) => {
      const d = (s.submittedAt || s.createdAt || "").slice(0, 10);
      if (d) dateMap[d] = (dateMap[d] || 0) + 1;
    });
    return Object.entries(dateMap)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, count]) => ({ date, count }));
  }, [all]);

  const scenarioMap = useMemo(() => {
    const map: Record<string, Scenario> = {};
    for (const sc of scenarios) {
      if (sc && sc.id) {
        map[sc.id] = sc;
      }
    }
    return map;
  }, [scenarios]);

  const getParticipantChallenges = (s: Session) => {
    return ALL_RESEARCH_CHALLENGES.map((ch) => {
      const sc = scenarioMap[ch.id];
      const attempt = (s.attempts || []).find(
        (a) => a.scenarioId === ch.id && a.attemptNumber === 1 && a.selectedAction !== null,
      ) || (s.attempts || []).find(
        (a) => a.scenarioId === ch.id && a.attemptNumber === 1,
      );

      if (!attempt) {
        return {
          id: ch.id,
          iv: ch.iv,
          missionCode: ch.missionCode,
          missionName: ch.missionName,
          title: sc?.title || ch.title,
          status: "pending" as const,
          selectedAction: null,
          isSafe: null,
          riskScore: null,
          disclosedCategory: "None",
          elapsedSec: null,
          createdAt: null,
        };
      }

      const matchedChoice = sc?.choices?.find(
        (c) => c.id === attempt.selectedAction || c.label === attempt.selectedAction,
      );
      const actionText = matchedChoice?.label || attempt.selectedAction || "No decision recorded";
      const isSafe =
        attempt.unsafe !== undefined
          ? !attempt.unsafe
          : matchedChoice
            ? !matchedChoice.unsafe
            : (attempt.correct ?? true);
      const riskScore =
        attempt.privacyRiskScore ??
        matchedChoice?.privacyRiskScore ??
        (isSafe ? 0 : 3);
      const disclosedCategory =
        attempt.disclosedInfoCategory ||
        matchedChoice?.disclosedInfoCategory ||
        (isSafe ? "None" : "Personal / Account Data");

      return {
        id: ch.id,
        iv: ch.iv,
        missionCode: ch.missionCode,
        missionName: ch.missionName,
        title: sc?.title || ch.title,
        status: "completed" as const,
        selectedAction: actionText,
        rawAction: attempt.selectedAction,
        isSafe,
        riskScore,
        disclosedCategory,
        elapsedSec: attempt.elapsedMs ? (attempt.elapsedMs / 1000).toFixed(1) : "—",
        createdAt: attempt.createdAt,
      };
    });
  };

  // Flattened responses for Original Responses audit table
  const auditAttempts = useMemo(() => {
    return all.flatMap((s) => {
      const participantId = s.code || s.participantId || "ANON";
      const status = s.status;
      const joinedAt = s.createdAt;
      const submittedAt = s.submittedAt;
      return (s.attempts || [])
        .filter((a) => a.attemptNumber === 1 && a.selectedAction !== null)
        .map((a) => {
          const sc = scenarioMap[a.scenarioId];
          const matchedChoice = sc?.choices?.find(
            (c) => c.id === a.selectedAction || c.label === a.selectedAction,
          );
          const fullActionText = matchedChoice?.label || a.selectedAction || "—";
          const isSafe =
            a.unsafe !== undefined
              ? !a.unsafe
              : matchedChoice
                ? !matchedChoice.unsafe
                : (a.correct ?? true);
          const riskScore =
            a.privacyRiskScore ??
            matchedChoice?.privacyRiskScore ??
            (isSafe ? 0 : 3);
          const disclosedCategory =
            a.disclosedInfoCategory ||
            matchedChoice?.disclosedInfoCategory ||
            (isSafe ? "None" : "Personal / Account Data");

          return {
            participantId,
            submissionId: s.submissionId || s.id,
            scenarioId: a.scenarioId,
            scenarioTitle:
              sc?.title || SCENARIO_TITLES[a.scenarioId] || a.scenarioId,
            primaryIV: a.primaryIV || getScenarioIv(a.scenarioId),
            selectedAction: fullActionText,
            rawAction: a.selectedAction,
            correct: a.correct,
            unsafe: !isSafe,
            privacyRiskScore: riskScore,
            disclosedCategory,
            elapsedMs: a.elapsedMs,
            timestamp: a.createdAt || s.submittedAt || s.createdAt,
            joinedAt,
            submittedAt,
            status,
            completedAllChallenges: scoreSummary(s.attempts).completed >= 20,
          };
        });
    });
  }, [all, scenarioMap]);

  // Filtered audit attempts
  const filteredAuditAttempts = useMemo(() => {
    return auditAttempts.filter((item) => {
      if (auditIvFilter !== "all" && item.primaryIV !== auditIvFilter) return false;
      if (auditSafetyFilter === "safe" && item.unsafe) return false;
      if (auditSafetyFilter === "unsafe" && !item.unsafe) return false;
      if (auditCompletionFilter === "completed_all" && !item.completedAllChallenges) return false;
      if (auditCompletionFilter === "partial" && item.completedAllChallenges) return false;
      if (auditSearch) {
        const query = auditSearch.toLowerCase();
        const match =
          item.participantId.toLowerCase().includes(query) ||
          item.scenarioId.toLowerCase().includes(query) ||
          item.scenarioTitle.toLowerCase().includes(query) ||
          item.selectedAction.toLowerCase().includes(query);
        if (!match) return false;
      }
      return true;
    });
  }, [auditAttempts, auditIvFilter, auditSafetyFilter, auditCompletionFilter, auditSearch]);

  const auditPageSize = 15;
  const paginatedAuditAttempts = filteredAuditAttempts.slice(
    auditPage * auditPageSize,
    (auditPage + 1) * auditPageSize,
  );

  // Flattened questionnaire survey responses for Original Responses audit
  const auditSurveyRows = useMemo(() => {
    const rows: {
      session: Session;
      participantId: string;
      submissionId: string;
      joinedAt: string;
      submittedAt: string | null;
      status: string;
      questionId: string;
      questionNumber: number;
      questionText: string;
      section: string;
      sectionTitle: string;
      role: string;
      variable: string;
      selectedOptionLabel: string;
      rawValue: number | null;
      answerStatus: "answered" | "skipped" | "not_answered";
      timestamp: string;
    }[] = [];

    all.forEach((s) => {
      const participantId = s.code || s.participantId || "ANON";
      const submissionId = s.submissionId || s.id;
      const joinedAt = s.createdAt;
      const submittedAt = s.submittedAt;
      const status = s.status;
      const timestamp = s.submittedAt || s.createdAt;

      questions.forEach((q) => {
        const ans = s.answers?.[q.id];
        const chosenOpt = q.options.find((o) => o.code === ans?.value);
        let selectedOptionLabel = "Not answered";
        let answerStatus: "answered" | "skipped" | "not_answered" = "not_answered";

        if (ans) {
          if (ans.status === "skipped") {
            answerStatus = "skipped";
            selectedOptionLabel = "Skipped by participant";
          } else if (ans.status === "answered" && ans.value !== null) {
            answerStatus = "answered";
            selectedOptionLabel = chosenOpt ? chosenOpt.label : `Code ${ans.value}`;
          } else if (ans.value !== null) {
            answerStatus = "answered";
            selectedOptionLabel = chosenOpt ? chosenOpt.label : `Code ${ans.value}`;
          }
        }

        const sec = sections.find((sec) => sec.id === q.section);

        rows.push({
          session: s,
          participantId,
          submissionId,
          joinedAt,
          submittedAt,
          status,
          questionId: q.id,
          questionNumber: q.number,
          questionText: q.text,
          section: q.section,
          sectionTitle: sec?.title || `Section ${q.section}`,
          role: sec?.role || q.dimension || "General",
          variable: q.variable,
          selectedOptionLabel,
          rawValue: ans?.value ?? null,
          answerStatus,
          timestamp,
        });
      });
    });

    return rows;
  }, [all]);

  const totalSurveyAnswersRecorded = useMemo(() => {
    return filtered.reduce((total, s) => {
      return (
        total +
        questions.filter(
          (q) => s.answers?.[q.id]?.status === "answered" && s.answers?.[q.id]?.value !== null,
        ).length
      );
    }, 0);
  }, [filtered]);

  const filteredAuditSurveyRows = useMemo(() => {
    return auditSurveyRows.filter((item) => {
      if (auditIvFilter !== "all") {
        if (auditIvFilter === "IV1" && item.section !== "B") return false;
        if (auditIvFilter === "IV2" && item.section !== "C") return false;
        if (auditIvFilter === "IV3" && item.section !== "D") return false;
        if (auditIvFilter === "IV4" && item.section !== "E") return false;
      }
      if (auditSearch) {
        const query = auditSearch.toLowerCase();
        const match =
          item.participantId.toLowerCase().includes(query) ||
          item.questionId.toLowerCase().includes(query) ||
          item.questionText.toLowerCase().includes(query) ||
          item.selectedOptionLabel.toLowerCase().includes(query) ||
          item.variable.toLowerCase().includes(query);
        if (!match) return false;
      }
      return true;
    });
  }, [auditSurveyRows, auditIvFilter, auditSearch]);

  const auditSurveyPageSize = 24;
  const paginatedAuditSurveyRows = filteredAuditSurveyRows.slice(
    auditSurveyPage * auditSurveyPageSize,
    (auditSurveyPage + 1) * auditSurveyPageSize,
  );

  // Grouped by Participant in Responses view
  const participantAuditGroups = useMemo(() => {
    return all
      .map((s) => {
        const challenges = getParticipantChallenges(s);
        const summary = scoreSummary(s.attempts);
        const completedChallenges = challenges.filter((c) => c.status === "completed");
        const safeCount = completedChallenges.filter((c) => c.isSafe).length;
        const unsafeCount = completedChallenges.filter((c) => c.isSafe === false).length;
        const avgRisk = completedChallenges.length
          ? (
              completedChallenges.reduce((sum, c) => sum + (c.riskScore ?? 0), 0) /
              completedChallenges.length
            ).toFixed(2)
          : "—";

        const answeredSurveyCount = questions.filter(
          (q) => s.answers?.[q.id]?.status === "answered" && s.answers?.[q.id]?.value !== null,
        ).length;
        const skippedSurveyCount = questions.filter(
          (q) => s.answers?.[q.id]?.status === "skipped",
        ).length;

        return {
          session: s,
          participantId: s.code || s.participantId || "ANON",
          joinedAt: s.createdAt,
          submittedAt: s.submittedAt,
          status: s.status,
          duration: formatDuration(s.createdAt, s.submittedAt),
          totalFinished: summary.completed,
          challenges,
          safeCount,
          unsafeCount,
          avgRisk,
          answeredSurveyCount,
          skippedSurveyCount,
        };
      })
      .filter((g) => {
        if (auditCompletionFilter === "completed_all" && g.totalFinished < 20) return false;
        if (auditCompletionFilter === "partial" && g.totalFinished >= 20) return false;
        if (auditSearch.trim()) {
          const q = auditSearch.trim().toLowerCase();
          const codeMatch =
            g.participantId.toLowerCase().includes(q) ||
            (g.session.submissionId || g.session.id || "").toLowerCase().includes(q);
          const hasMatchingScenario = g.challenges.some(
            (c) =>
              c.title.toLowerCase().includes(q) ||
              (c.selectedAction && c.selectedAction.toLowerCase().includes(q)),
          );
          const hasMatchingQuestion = questions.some((ques) => {
            const ans = g.session.answers?.[ques.id];
            const opt = ques.options.find((o) => o.code === ans?.value);
            return (
              ques.id.toLowerCase().includes(q) ||
              ques.text.toLowerCase().includes(q) ||
              (opt && opt.label.toLowerCase().includes(q))
            );
          });
          if (!codeMatch && !hasMatchingScenario && !hasMatchingQuestion) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const numA = parseInt(String(a.participantId || "0"), 10);
        const numB = parseInt(String(b.participantId || "0"), 10);
        if (!isNaN(numA) && !isNaN(numB) && numA !== numB) return numA - numB;
        return String(a.participantId || "").localeCompare(String(b.participantId || ""));
      });
  }, [all, auditCompletionFilter, auditSearch, getParticipantChallenges, scenarioMap]);

  const participantPageSize = 5;
  const paginatedParticipantGroups = participantAuditGroups.slice(
    auditParticipantPage * participantPageSize,
    (auditParticipantPage + 1) * participantPageSize,
  );

  const historyPageSize = 50;
  const historySessions = useMemo(() => {
    return realSessions
      .filter((s) => {
        if (historyStatusFilter === "completed" && s.status === "draft") return false;
        if (historyStatusFilter === "draft" && s.status !== "draft") return false;
        if (historyStatusFilter !== "all" && historyStatusFilter !== "completed" && historyStatusFilter !== "draft") {
          if (s.status !== historyStatusFilter) return false;
        }
        if (historyChallengeFilter === "completed_all") {
          if (scoreSummary(s.attempts).completed < 20) return false;
        } else if (historyChallengeFilter === "partial") {
          if (scoreSummary(s.attempts).completed >= 20) return false;
        }
        if (historySearch.trim()) {
          const q = historySearch.trim().toLowerCase();
          const cleanCode = (s.code ?? "").trim();
          const numericCode = /^\d+$/.test(cleanCode) ? String(parseInt(cleanCode, 10)) : "";
          const codeMatch =
            cleanCode.toLowerCase().includes(q) ||
            (numericCode !== "" && numericCode.includes(q));
          const subMatch = (s.submissionId || s.id)?.toLowerCase().includes(q);
          const partMatch = (s.participantId ?? "").toLowerCase().includes(q);
          if (!codeMatch && !subMatch && !partMatch) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const codeA = String(a.code || a.participantId || a.id || "").trim();
        const codeB = String(b.code || b.participantId || b.id || "").trim();
        const numA = /^\d+$/.test(codeA) ? parseInt(codeA, 10) : NaN;
        const numB = /^\d+$/.test(codeB) ? parseInt(codeB, 10) : NaN;
        if (!isNaN(numA) && !isNaN(numB) && numA !== numB) return numA - numB;
        if (!isNaN(numA) && isNaN(numB)) return -1;
        if (isNaN(numA) && !isNaN(numB)) return 1;
        return codeA.localeCompare(codeB, undefined, { numeric: true, sensitivity: "base" });
      });
  }, [realSessions, historyStatusFilter, historyChallengeFilter, historySearch]);

  const historySubmitted = useMemo(() => {
    return realSessions.filter(
      (s) =>
        s.status === "submitted_complete" ||
        s.status === "submitted_with_missing",
    );
  }, [realSessions]);

  const historyUniqueParticipants = useMemo(() => {
    return new Set(
      realSessions.map((s) => s.participantId || s.code),
    ).size;
  }, [realSessions]);

  const historyAllCompletedCount = useMemo(() => {
    return realSessions.filter((s) => scoreSummary(s.attempts).completed >= 20).length;
  }, [realSessions]);

  const historyAvgDurationStr = useMemo(() => {
    const durations = realSessions
      .filter((s) => s.submittedAt && s.createdAt)
      .map((s) => {
        const start = new Date(s.createdAt).getTime();
        const end = new Date(s.submittedAt!).getTime();
        return end > start ? (end - start) / 1000 : 0;
      })
      .filter((d) => d > 0);
    if (!durations.length) return "—";
    const avgSec = Math.round(durations.reduce((a, b) => a + b, 0) / durations.length);
    const m = Math.floor(avgSec / 60);
    const s = avgSec % 60;
    return `${m}m ${s}s`;
  }, [realSessions]);

  const historySafeDecisionRate = useMemo(() => {
    const attempts = realSessions
      .flatMap((s) => s.attempts || [])
      .filter((a) => a.attemptNumber === 1 && a.selectedAction !== null);
    if (!attempts.length) return 0;
    const safeCount = attempts.filter((a) => !a.unsafe).length;
    return Math.round((safeCount / attempts.length) * 100);
  }, [realSessions]);

  const paginatedHistorySessions = useMemo(() => {
    return historySessions.slice(
      historyPage * historyPageSize,
      (historyPage + 1) * historyPageSize,
    );
  }, [historySessions, historyPage, historyPageSize]);

  return (
    <div className="admin-layout">
      <aside className="admin-sidebar">
        <div className="admin-sidebar-header">
          <div className="admin-brand-icon">
            <ShieldCheck size={18} />
          </div>
          <div className="admin-brand-info">
            <span className="admin-brand-title">Research Workspace</span>
            <span className="admin-brand-status">
              <span className="admin-status-dot online" />
              Active Research Study
            </span>
          </div>
        </div>

        <nav aria-label="Researcher navigation" className="admin-sidebar-nav">
          {navSections.map((sec) => (
            <div key={sec.heading} className="admin-nav-group">
              <span className="admin-nav-heading">{sec.heading}</span>
              <div className="admin-nav-list">
                {sec.items.map((item) => {
                  const p = item.id;
                  const isSelected =
                    p === ""
                      ? active === ""
                      : p === "threats"
                        ? isThreatSection
                        : p === "supplementary"
                          ? active === "supplementary" || active === "privacy-dv"
                          : p === "performance"
                            ? active === "performance" || active === "game-analytics"
                            : active === p;

                  const badgeText =
                    item.badge === "count"
                      ? counts.totalSubmissions
                      : item.badge;

                  return (
                    <TabLink
                      key={p}
                      href={href(p)}
                      onNavigate={navigateTab}
                      className={`admin-nav-item ${isSelected ? "selected" : ""}`}
                      title={item.label}
                    >
                      <div className="admin-nav-item-left">
                        <item.icon size={17} className="admin-nav-icon" />
                        <span className="admin-nav-label">{item.label}</span>
                      </div>
                      {badgeText !== undefined && (
                        <span className={`admin-nav-badge ${isSelected ? "active" : ""}`}>
                          {badgeText}
                        </span>
                      )}
                    </TabLink>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="admin-sidebar-bottom">
          <div className="admin-profile-card">
            <div className="admin-profile-avatar">
              <UserCheck size={16} />
            </div>
            <div className="admin-profile-info">
              <span className="admin-profile-name">
                Authorized Researcher
              </span>
              <span className="admin-profile-meta">
                {`${counts.totalSubmissions} Submissions · UTC+05:30`}
              </span>
            </div>
            <button
              type="button"
              className="admin-profile-logout"
              onClick={async () => {
                await api("auth/logout", {});
                router.replace("/admin/login");
                router.refresh();
              }}
              title="Sign out of researcher session"
              aria-label="Sign out of researcher session"
            >
              <LogOut size={14} />
            </button>
          </div>
        </div>
      </aside>

      <div className="admin-main">
        <div className="admin-top">
          <div className="admin-top-breadcrumb">
            <span>
              Cyber Campus /{" "}
              <strong>
                {navs.find((n) => n[0] === active)?.[1] ??
                  (isThreatSection
                    ? "Threat Analysis (IV1–IV4)"
                    : active === "privacy-dv"
                      ? "User Privacy (DV)"
                      : active === "game-analytics"
                        ? "Game Performance"
                        : "Research Workspace")}
              </strong>
            </span>
            <span className="admin-tz-badge">Asia/Colombo (UTC+05:30)</span>
          </div>
          <div className="admin-top-right-group">
            <span className="admin-sync-badge" title="Research Workspace parts update automatically as participants join and complete missions">
              <span className="admin-status-dot online" />
              <span>Workspace Sync Active</span>
            </span>
            <div className="admin-action-buttons" role="group" aria-label="Workspace actions">
              <button
                type="button"
                className={`admin-refresh-btn${justRefreshed ? " is-refreshed" : ""}`}
                disabled={liveRefreshing || resetting}
                onClick={async () => {
                  setLiveRefreshing(true);
                  setJustRefreshed(false);
                  try {
                    await fetchLatestWorkspaceData();
                    router.refresh();
                    setJustRefreshed(true);
                  } finally {
                    setLiveRefreshing(false);
                  }
                }}
                title="Refresh workspace parts with latest participant responses"
                aria-label="Refresh workspace data"
              >
                {justRefreshed ? (
                  <Check size={15} strokeWidth={2.4} />
                ) : (
                  <RotateCcw size={15} strokeWidth={2.2} className={liveRefreshing ? "animate-spin" : ""} />
                )}
                <span>
                  {liveRefreshing
                    ? "Refreshing…"
                    : justRefreshed
                      ? "Updated"
                      : "Refresh"}
                </span>
              </button>
              <button
                type="button"
                className="admin-reset-btn"
                disabled={resetting || liveRefreshing}
                onClick={() => setShowResetConfirm(true)}
                title="Remove all participant submissions and reset workspace counters to zero"
                aria-label="Reset workspace data"
              >
                <Trash2 size={15} strokeWidth={2.2} />
                <span>{resetting ? "Resetting…" : "Reset Data"}</span>
              </button>
            </div>
            {!demo && (
              <button
                type="button"
                className="button secondary small admin-mobile-signout"
                onClick={async () => {
                  await api("auth/logout", {});
                  router.replace("/admin/login");
                  router.refresh();
                }}
                title="Sign out of researcher session"
                aria-label="Sign out of researcher session"
              >
                <LogOut size={15} /> <span>Sign out</span>
              </button>
            )}
          </div>
        </div>

        {showResetConfirm && (
          <div
            className="modal-backdrop"
            role="presentation"
            onClick={() => {
              if (!resetting) setShowResetConfirm(false);
            }}
          >
            <div
              className="modal-dialog admin-confirm-dialog"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="reset-workspace-dialog-title"
              aria-describedby="reset-workspace-dialog-desc"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="modal-header">
                <div className="modal-title" id="reset-workspace-dialog-title">
                  <span className="admin-confirm-icon">
                    <AlertTriangle size={18} />
                  </span>
                  <span>Reset all workspace data?</span>
                </div>
                <button
                  type="button"
                  className="close-btn"
                  disabled={resetting}
                  onClick={() => setShowResetConfirm(false)}
                  aria-label="Close confirmation dialog"
                >
                  <X size={16} />
                </button>
              </div>
              <p id="reset-workspace-dialog-desc" className="admin-confirm-desc">
                This will permanently delete all participant submissions and reset workspace counters back to zero. This action cannot be undone.
              </p>
              <div className="admin-confirm-actions">
                <button
                  type="button"
                  className="admin-confirm-cancel"
                  disabled={resetting}
                  onClick={() => setShowResetConfirm(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="admin-confirm-danger"
                  disabled={resetting}
                  onClick={async () => {
                    setResetting(true);
                    setError("");
                    try {
                      await api("admin/reset");
                      setLiveSessions([]);
                      setShowResetConfirm(false);
                      router.refresh();
                    } catch (err) {
                      setShowResetConfirm(false);
                      setError(
                        err instanceof Error
                          ? err.message
                          : "Unable to reset workspace data.",
                      );
                    } finally {
                      setResetting(false);
                    }
                  }}
                >
                  <Trash2 size={15} strokeWidth={2.2} />
                  <span>{resetting ? "Resetting Data…" : "Yes, Reset All Data"}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {error && <ErrorBox message={error} />}

        <PageHeading
          label="STUDENT PRIVACY RESEARCH"
          title={
            selected
              ? selected.id + " · Response distribution"
              : active === "demographics"
                ? "Participant Demographics (Q1–Q4)"
                : active === "statistics"
                  ? "Statistical Analysis & Hypothesis Testing"
                : active === "links-mission"
                  ? "Scam & Malicious Link Mission Definition (IV4)"
                  : active === "links-analysis"
                    ? "Scam & Malicious Link Investigation (IV4)"
                    : active === "phishing"
                      ? "Phishing Investigation (IV1)"
                      : active === "pretexting"
                        ? "Pretexting Detection (IV2)"
                        : active === "impersonation"
                          ? "Impersonation Investigation (IV3)"
                          : active === "supplementary" || active === "privacy-dv"
                            ? "Supplementary Items · User Privacy (DV)"
                            : active === "performance" || active === "game-analytics"
                              ? "Cyber Investigation Performance Analytics"
                              : active === "responses"
                                ? "Original Participant Responses (Read-Only)"
                                : active === "history"
                                  ? "Participant Submission History"
                                  : active === "exports"
                                    ? "Secure Research Data Export Centre"
                                    : active === "threats" || active === "iv-analysis"
                                      ? "Threat Analysis & Impact Comparison (IV1–IV4)"
                                      : active === "questions"
                                        ? "Every question. Its own perspective."
                                        : active === "report"
                                          ? "All-question research report"
                                          : "Cyber Campus Research Workspace"
          }
        >
          {active === "statistics"
            ? "Parametric and non-parametric statistical tests, correlation matrices, multiple regression, and reliability analysis."
            : active === "threats" || active === "iv-analysis"
              ? "Comparative analysis across the four social engineering threat categories (IV1–IV4) and their relationship with User Privacy."
            : active === "links-mission"
              ? "Dedicated mission definition and question overview for SC01–SC05."
              : active === "links-analysis"
                ? "Empirical analysis of student vulnerability to deceptive online scams and malicious links."
                : active === "phishing"
                  ? "Empirical analysis of phishing detection, credential exposure, and reporting behavior."
                  : active === "pretexting"
                    ? "Empirical analysis of pretexts, psychological manipulation, and disclosure decisions."
                    : active === "impersonation"
                      ? "Empirical analysis of fake profiles, faculty impersonation, and identity verification."
                      : active === "supplementary" || active === "privacy-dv"
                        ? "Standardized User Privacy construct measurement (Q19–Q25) alongside simulated decision data."
                        : active === "responses"
                          ? "Immutable audit table of raw participant challenge decisions and survey entries."
                          : active === "history"
                            ? "Session records, timestamps, and validation statuses."
                            : "Descriptive, item-level findings from submitted research responses."}
        </PageHeading>

        {/* Global Filter Bar */}
        {/* Simplified Global Research Filters */}
        <GlobalResearchFilters
          filters={filters}
          onChange={(next) => {
            setFilters(next);
            setPage(0);
            const q = new URLSearchParams(
              Object.entries(next).filter(([, v]) => v) as [string, string][],
            );
            history.replaceState(
              null,
              "",
              location.pathname + (q.toString() ? "?" + q.toString() : ""),
            );
          }}
          filteredCount={all.length}
          totalCount={realSessions.filter((s) => s.mode !== "practice").length}
          activeSection={active}
        />

        {/* Threat Analysis Sub-Navigation */}
        {isThreatSection && (
          <div className="stats-tab-nav" style={{ marginBottom: "1.5rem" }}>
            <TabLink
              href={href("threats")}
              onNavigate={navigateTab}
              className={`stats-tab-btn ${active === "threats" || active === "iv-analysis" ? "active" : ""}`}
            >
              <ShieldAlert size={15} />
              <span>IV1–IV4 Comparison</span>
            </TabLink>
            <TabLink
              href={href("phishing")}
              onNavigate={navigateTab}
              className={`stats-tab-btn ${active === "phishing" ? "active" : ""}`}
            >
              <Mail size={15} />
              <span>IV1: Phishing</span>
            </TabLink>
            <TabLink
              href={href("pretexting")}
              onNavigate={navigateTab}
              className={`stats-tab-btn ${active === "pretexting" ? "active" : ""}`}
            >
              <Layers size={15} />
              <span>IV2: Pretexting</span>
            </TabLink>
            <TabLink
              href={href("impersonation")}
              onNavigate={navigateTab}
              className={`stats-tab-btn ${active === "impersonation" ? "active" : ""}`}
            >
              <UserCheck size={15} />
              <span>IV3: Impersonation</span>
            </TabLink>
            <TabLink
              href={href("links-analysis")}
              onNavigate={navigateTab}
              className={`stats-tab-btn ${active === "links-analysis" ? "active" : ""}`}
            >
              <AlertTriangle size={15} />
              <span>IV4: Online Scams &amp; Links</span>
            </TabLink>
            <TabLink
              href={href("links-mission")}
              onNavigate={navigateTab}
              className={`stats-tab-btn ${active === "links-mission" ? "active" : ""}`}
            >
              <Compass size={15} />
              <span>IV4 Scenario Definitions</span>
            </TabLink>
          </div>
        )}

        {/* =====================================================================
            1. OVERVIEW
            ===================================================================== */}
        {active === "" && (
          <div className="space-y-6">
            <div className="stats-grid four">
              <Stat
                label="Total Submissions"
                value={counts.totalSubmissions}
                detail="All completed research responses"
              />
              <Stat
                label="Unique Participants"
                value={counts.uniqueParticipants}
                detail="Reliably measurable unique individuals"
              />
              <Stat
                label="Submitted Complete"
                value={counts.complete}
                detail={`All ${questions.length} items answered without skips`}
              />
              <Stat
                label="Submitted with Missing"
                value={counts.missing}
                detail="At least one skipped or missing answer"
              />
            </div>

            {/* Quality & Engagement Row */}
            <div className="stats-grid four">
              <Stat
                label="Challenge Decisions"
                value={first.filter((a) => a.selectedAction !== null).length}
                detail="Recorded first-attempt challenge responses"
              />
              <Stat
                label="Data Completeness"
                value={
                  counts.totalSubmissions
                    ? Math.round((counts.complete / counts.totalSubmissions) * 100)
                    : 0
                }
                detail="Percentage of fully complete submissions"
              />
              <Stat
                label="Started Cyber Missions"
                value={counts.games}
                detail="Participants engaging in cyber challenges"
              />
              <Stat
                label="All 20 Scenarios Finished"
                value={
                  filtered.filter(
                    (s) => scoreSummary(s.attempts).completed >= 20,
                  ).length
                }
                detail="Evaluated all 20 research challenges"
              />
            </div>

            {/* Research Trends & Threat Snapshot */}
            <div className="dashboard-grid">
              <section className="card">
                <div className="card-top">
                  <h2>Research Collection Trends</h2>
                  <span className="tag">Daily Submissions</span>
                </div>
                <p className="small-copy">
                  Daily research submission velocity recorded under Asia/Colombo timezone.
                </p>
                {counts.totalSubmissions === 0 ? (
                  <div className="flex flex-col items-center justify-center h-52 border border-dashed rounded-lg text-muted text-xs p-4 mt-4">
                    <Clock size={28} className="mb-2 opacity-40 text-cyan" />
                    <p className="font-semibold text-foreground text-sm">No research responses available yet</p>
                    <p className="text-[11px] text-muted mt-1">Submission velocity and daily trends will display as participant data arrives.</p>
                  </div>
                ) : (
                  <div style={{ height: 240, width: "100%", marginTop: "1rem" }}>
                    <AdminBarChart
                      height={240}
                      data={trendData.length ? trendData : [{ date: "Today", count: counts.totalSubmissions }]}
                      grid={{ vertical: false }}
                      xAxis={{ dataKey: "date", tick: { fontSize: 11 } }}
                      yAxis={{ tick: { fontSize: 11 }, allowDecimals: false }}
                      bars={[{ dataKey: "count", name: "Submissions", fill: "#06b6d4", radius: [4, 4, 0, 0] }]}
                    />
                  </div>
                )}
              </section>

              <section className="card">
                <div className="card-top">
                  <h2>Threat Drivers Snapshot</h2>
                  <TabLink href={href("threats")} onNavigate={navigateTab} className="text-link">
                    Compare All 4 Threats
                  </TabLink>
                </div>
                <p className="small-copy">
                  Empirical simulated privacy risk across the four independent variables.
                </p>
                {allAttempts.length === 0 ? (
                  <div className="flex flex-col items-center justify-center h-52 border border-dashed rounded-lg text-muted text-xs p-4 mt-4">
                    <ShieldCheck size={28} className="mb-2 opacity-40 text-cyan" />
                    <p className="font-semibold text-foreground text-sm">No research responses available yet</p>
                    <p className="text-[11px] text-muted mt-1">Threat drivers will be calculated automatically when participants evaluate challenges.</p>
                  </div>
                ) : (
                  <div className="space-y-3 mt-3">
                    {threatSummary.metrics.map((m) => (
                      <div
                        key={m.threatKey}
                        className="p-2.5 rounded bg-surface border flex items-center justify-between text-xs"
                      >
                        <div>
                          <strong className="block text-foreground font-semibold">
                            {m.primaryIV}: {m.threatName}
                          </strong>
                          <span className="text-muted text-[11px]">
                            {m.completedAttempts} Evaluations · Unsafe Rate: {m.unsafeRate}%
                          </span>
                        </div>
                        <div className="text-right">
                          <strong className="text-sm font-mono text-cyan block">
                            {m.privacyRiskScore}%
                          </strong>
                          <span className="text-[10px] text-muted">Risk Score</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>

            {/* Questionnaire at a glance */}
            <div className="dashboard-grid">
              <section className="card">
                <div className="card-top">
                  <h2>Questionnaire Instrument Structure</h2>
                  <TabLink className="text-link" href={href("demographics")} onNavigate={navigateTab}>
                    View Demographics
                  </TabLink>
                </div>
                <p>
                  Six research sections. Four independent variables and one
                  dependent variable. Demographics describe the Sri Lankan university sample.
                </p>
                {sections.map((s) => (
                  <TabLink
                    href={href(s.id === "A" ? "demographics" : "questions/" + s.questions[0])}
                    onNavigate={navigateTab}
                    key={s.id}
                    className="section-summary"
                  >
                    <span className="section-letter">{s.id}</span>
                    <div>
                      <strong>{s.title}</strong>
                      <small>
                        {s.questions[0]}–{s.questions.at(-1)} ·{" "}
                        {s.questions.length} items
                      </small>
                    </div>
                    <span className="tag">{s.role}</span>
                  </TabLink>
                ))}
              </section>

              <section className="card tinted-card">
                <h3>Methodological Data Quality Principles</h3>
                <p>
                  Simulated decision making, self-reported privacy concerns, and demographic profiles
                  are kept distinct. This research platform strictly avoids inventing an arbitrary composite
                  index that would obscure distinct behavioral dimensions.
                </p>
                <div className="mt-4 flex gap-2 flex-wrap">
                  <TabLink href={href("responses")} onNavigate={navigateTab} className="button secondary small">
                    <Database size={14} /> Original Responses
                  </TabLink>
                  <TabLink href={href("exports")} onNavigate={navigateTab} className="button secondary small">
                    <Download size={14} /> Export Datasets
                  </TabLink>
                </div>
              </section>
            </div>

            {/* Recent Participant Submissions */}
            <section className="card">
              <div className="card-top">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="eyebrow text-cyan font-bold flex items-center gap-1">
                      <Users size={13} /> PARTICIPANT ROSTER
                    </span>
                  </div>
                  <h2 className="text-xl font-bold mt-1">Recent Participant Submissions</h2>
                  <p className="text-xs text-muted mt-1">
                    Direct access to the most recent participant sessions recorded in this research study.
                  </p>
                </div>
                <TabLink
                  href={href("history")}
                  onNavigate={navigateTab}
                  className="button secondary small text-xs"
                >
                  <History size={13} />
                  <span>View All Submissions</span>
                </TabLink>
              </div>

              {historySessions.length === 0 ? (
                <div className="flex flex-col items-center justify-center p-8 border border-dashed rounded-lg text-muted text-xs mt-3">
                  <Users size={28} className="mb-2 opacity-40 text-cyan" />
                  <p className="font-semibold text-foreground text-sm">No research participants enrolled yet</p>
                  <p className="text-[11px] text-muted mt-1">Participants will appear here automatically when they join and record mission responses.</p>
                </div>
              ) : (
                <div className="table-scroll mt-3" tabIndex={0} role="region" aria-label="Recent participants table">
                  <table>
                    <thead>
                      <tr>
                        <th className="sticky-col-header">Participant</th>
                        <th>Status</th>
                        <th>Joined &amp; Submitted</th>
                        <th>Challenges (20)</th>
                        <th>Survey ({questions.length})</th>
                        <th>Risk Score</th>
                        <th className="text-right pr-4">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...historySessions].reverse().slice(0, 5).map((s) => {
                        const challenges = getParticipantChallenges(s);
                        const completedCount = challenges.filter((c) => c.status === "completed").length;
                        const answeredSurveyCount = questions.filter(
                          (q) => s.answers?.[q.id]?.status === "answered" && s.answers?.[q.id]?.value !== null,
                        ).length;
                        const duration = formatDuration(s.createdAt, s.submittedAt);
                        const avgRisk = completedCount
                          ? (
                              challenges
                                .filter((c) => c.status === "completed")
                                .reduce((sum, c) => sum + (c.riskScore ?? 0), 0) / completedCount
                            ).toFixed(2)
                          : "—";

                        return (
                          <tr key={s.submissionId || s.id} className="hover:bg-surface/50">
                            <td className="sticky-col-cell">
                              <span className="font-mono font-bold text-xs px-2 py-0.5 rounded bg-surface border border-border/70 text-foreground">
                                {s.code || s.participantId || s.id.slice(0, 8)}
                              </span>
                            </td>
                            <td>
                              {s.status === "submitted_complete" ? (
                                <span className="tag text-[11px] border-emerald/30 text-emerald bg-emerald/5 inline-flex items-center gap-1">
                                  <CheckCircle size={11} /> Completed
                                </span>
                              ) : s.status === "submitted_with_missing" ? (
                                <span className="tag text-[11px] border-amber/30 text-amber bg-amber/5 inline-flex items-center gap-1">
                                  <AlertTriangle size={11} /> Missing Items
                                </span>
                              ) : (
                                <span className="tag text-[11px] border-cyan/30 text-cyan bg-cyan/5 inline-flex items-center gap-1">
                                  <Clock size={11} /> In Progress
                                </span>
                              )}
                            </td>
                            <td className="whitespace-nowrap text-xs">
                              <strong className="text-foreground font-mono">
                                {s.submittedAt ? colomboTime(s.submittedAt) : "In Progress"}
                              </strong>
                              <span className="text-[11px] text-muted block">
                                Joined {colomboTime(s.createdAt)} · {duration}
                              </span>
                            </td>
                            <td>
                              <span className={`text-xs font-bold ${completedCount >= 20 ? "text-emerald" : "text-cyan"}`}>
                                {completedCount} / 20
                              </span>
                            </td>
                            <td>
                              <span className="text-xs font-mono">
                                <strong>{answeredSurveyCount}</strong> / {questions.length}
                              </span>
                            </td>
                            <td>
                              <span className="font-mono text-xs font-semibold text-foreground">
                                {avgRisk} <span className="text-[10px] text-muted">/ 4</span>
                              </span>
                            </td>
                            <td className="whitespace-nowrap text-right pr-4">
                              <div className="flex items-center justify-end gap-2">
                                <TabLink
                                  href={href("history")}
                                  onNavigate={navigateTab}
                                  onClick={() => {
                                    setHistorySearch(s.code || s.participantId || "");
                                    setExpandedParticipantId(s.submissionId || s.id);
                                  }}
                                  className="button secondary small text-xs flex items-center gap-1 py-1 px-2.5"
                                  title="Inspect participant dossier in Submission History"
                                >
                                  <Eye size={12} />
                                  <span>Dossier</span>
                                </TabLink>
                                <TabLink
                                  href={href("responses")}
                                  onNavigate={navigateTab}
                                  onClick={() => {
                                    setAuditSearch(s.code || s.participantId || "");
                                    setAuditViewMode("participants");
                                    setExpandedAuditParticipantId(s.id);
                                  }}
                                  className="button secondary small text-xs flex items-center gap-1 py-1 px-2 text-cyan hover:text-cyan"
                                  title="View raw responses and decisions in audit log"
                                >
                                  <span>Responses</span>
                                  <ArrowUpRight size={11} />
                                </TabLink>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}

        {/* =====================================================================
            2. DEMOGRAPHICS
            ===================================================================== */}
        {active === "demographics" && (
          <div className="space-y-6">
            <div className="card">
              <div className="card-top">
                <div>
                  <span className="eyebrow text-cyan font-bold">SECTION A · PARTICIPANT PROFILE</span>
                  <h2 className="text-xl font-bold mt-1">Sample Demographics (Q1–Q4)</h2>
                  <p className="text-xs text-muted mt-1 max-w-3xl leading-relaxed">
                    Descriptive aggregate distributions for participating university students across Sri Lanka.
                    These variables characterize the research sample without compromising individual participant privacy.
                  </p>
                </div>
                <span className="tag">N = {filtered.length} Responses</span>
              </div>
            </div>

            {filtered.length === 0 ? (
              <div className="card text-center p-8 border-dashed">
                <Users size={40} className="mx-auto text-cyan mb-3" />
                <h3 className="text-base font-bold">No research responses available yet</h3>
                <p className="text-xs text-muted max-w-md mx-auto mt-1">
                  Participant demographic summaries and distributions across age, gender, university, and academic faculty will automatically appear here once research participants submit Section A.
                </p>
              </div>
            ) : (
              <div className="space-y-6">
                {questions.filter((q) => q.section === "A").map((q) => {
                  const agg = aggregateQuestion(q, filtered);
                  return (
                    <div key={q.id} className="card">
                      <div className="card-top">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="question-number">{q.id}</span>
                            <span className="tag">SECTION A · PROFILE</span>
                          </div>
                          <h3 className="text-lg font-bold mt-1">{q.text}</h3>
                          <p className="text-xs text-muted mt-0.5">{q.variable}</p>
                        </div>
                        <div className="text-right text-xs text-muted">
                          <div>Valid Responses: <strong className="text-foreground">{agg.validN}</strong></div>
                          <div>Missing: <strong className="text-foreground">{agg.missingN}</strong></div>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mt-4 items-center">
                        <div style={{ height: Math.max(180, agg.rows.length * 40), width: "100%" }}>
                          <AdminBarChart
                            layout="vertical"
                            height={Math.max(180, agg.rows.length * 40)}
                            data={agg.rows}
                            margin={{ top: 5, right: 30, left: 10, bottom: 5 }}
                            grid={{ horizontal: false }}
                            xAxis={{ type: "number", domain: [0, 100], unit: "%", tick: { fontSize: 11 } }}
                            yAxis={{ type: "category", dataKey: "label", tick: { fontSize: 11 }, width: 140 }}
                            tooltipLabel="Percentage"
                            bars={[{ dataKey: "percentage", name: "Percentage", fill: "#06b6d4", radius: [0, 4, 4, 0] }]}
                          />
                        </div>

                        <div className="table-scroll">
                          <table>
                            <thead>
                              <tr>
                                <th>Category</th>
                                <th>Code</th>
                                <th>Count (n)</th>
                                <th>Percentage (%)</th>
                              </tr>
                            </thead>
                            <tbody>
                              {agg.rows.map((r) => (
                                <tr key={r.code}>
                                  <th>{r.label}</th>
                                  <td><code>{r.code}</code></td>
                                  <td>{r.count}</td>
                                  <td><strong>{r.percentage.toFixed(1)}%</strong></td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* =====================================================================
            3. SCAM & MALICIOUS LINK MISSION DEFINITION (IV4)
            ===================================================================== */}
        {active === "links-mission" && (
          <div className="space-y-6">
            <div className="card">
              <div className="card-top">
                <div>
                  <span className="eyebrow text-amber font-bold">IV4 · OPERATIONAL INSTRUMENT DEFINITION</span>
                  <h2 className="text-xl font-bold mt-1">
                    Scam &amp; Malicious Link Investigation Mission (SC01–SC05)
                  </h2>
                  <p className="text-xs text-muted mt-1 max-w-3xl leading-relaxed">
                    This section documents the experimental scenarios, wording, and decision options configured for
                    Independent Variable 4 (Online Scams &amp; Malicious Link Threats). Evaluates fake online storefronts,
                    rental deposit scams, unencrypted payment gateways, malicious OAuth event links, and advance-fee internship scams.
                  </p>
                </div>
                <div className="flex gap-2">
                  <span className="tag">5 Challenges</span>
                  <TabLink href={href("links-analysis")} onNavigate={navigateTab} className="button secondary small">
                    View Empirical Analysis →
                  </TabLink>
                </div>
              </div>
            </div>

            <div className="space-y-6">
              {SCENARIO_STORIES.filter((sc) => sc.id.startsWith("SC")).map((sc, idx) => {
                const live = scenarioMap[sc.id];
                const title = live?.title ?? sc.fullTitle;
                const situation = live?.situation ?? sc.situation;
                const message = live?.message ?? sc.message;
                const choices = live?.choices ?? sc.choices;
                return (
                <div key={sc.id} className="card border-l-4 border-l-amber">
                  <div className="flex items-center justify-between gap-3 flex-wrap border-b pb-3">
                    <div className="flex items-center gap-2">
                      <span className="question-number">{sc.id}</span>
                      <span className="tag amber">Challenge 0{idx + 1} of 05</span>
                      <h3 className="text-base font-bold ml-1">{title}</h3>
                    </div>
                    <span className="text-xs font-mono text-muted">Online Scams &amp; Malicious Links (IV4)</span>
                  </div>

                  <div className="mt-3">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-muted">Scenario Briefing:</h4>
                    <p className="mt-1 text-sm bg-surface p-3 rounded border leading-relaxed">
                      {situation}
                    </p>
                    <p className="mt-2 text-xs text-muted bg-surface p-2.5 rounded border leading-relaxed">
                      &ldquo;{message}&rdquo;
                    </p>
                  </div>

                  <div className="mt-3">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-muted mb-2">Response Options:</h4>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                      {choices.map((opt) => {
                        const isSafest = opt.id === sc.correctAction;
                        return (
                        <div
                          key={opt.id}
                          className={`p-2.5 rounded border ${
                            isSafest
                              ? "bg-emerald/10 border-emerald/40 text-emerald"
                              : "bg-surface"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold uppercase">{opt.id}</span>
                            <span
                              className={`text-[10px] py-0.5 px-1.5 rounded ${
                                isSafest
                                  ? "bg-emerald text-white"
                                  : opt.unsafe
                                    ? "bg-red/10 text-red"
                                    : "bg-surface-subtle text-muted"
                              }`}
                            >
                              {isSafest ? "Safest Action" : opt.unsafe ? "Unsafe Choice" : "Safe Alternative"}
                            </span>
                          </div>
                          <p className="mt-1 leading-normal text-foreground">{opt.label}</p>
                        </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="mt-4 p-3 rounded bg-emerald/5 border border-emerald/20 text-xs">
                    <strong className="text-emerald block font-semibold flex items-center gap-1.5">
                      <CheckCircle2 size={14} /> Validated Rationale:
                    </strong>
                    <p className="mt-1 text-foreground leading-relaxed">{sc.explanation}</p>
                    <p className="mt-1 text-muted text-[11px] leading-relaxed">
                      <strong>Risk Consequence:</strong> {sc.consequence}
                    </p>
                  </div>
                </div>
                );
              })}
            </div>
          </div>
        )}

        {/* =====================================================================
            4. SCAM & MALICIOUS LINK INVESTIGATION ANALYSIS (IV4)
            ===================================================================== */}
        {active === "links-analysis" && (
          <ThreatAnalysisPanel
            ivCode="IV4"
            threatName="Online Scams & Malicious Link Threats"
            missionCode="M04"
            description="Empirical research analysis of student susceptibility to fraudulent storefronts, rental deposit scams, unencrypted payment gateways, malicious OAuth links, and advance-fee internship scams."
            scenarioIds={["SC01", "SC02", "SC03", "SC04", "SC05"]}
            attempts={first}
          />
        )}

        {/* =====================================================================
            5. PHISHING INVESTIGATION (IV1)
            ===================================================================== */}
        {active === "phishing" && (
          <ThreatAnalysisPanel
            ivCode="IV1"
            threatName="Phishing Investigation"
            missionCode="M01"
            description="Empirical research analysis of deceptive emails, suspicious SMS lures, physical QR traps, malicious attachments, and lookalike authentication portals."
            scenarioIds={["PH01", "PH02", "PH03", "PH04", "PH05"]}
            attempts={first}
          />
        )}

        {/* =====================================================================
            6. PRETEXTING DETECTION (IV2)
            ===================================================================== */}
        {active === "pretexting" && (
          <ThreatAnalysisPanel
            ivCode="IV2"
            threatName="Pretexting Detection"
            missionCode="M02"
            description="Empirical research analysis of fabricated IT support requests, emergency fine holds, bogus statutory census requests, network maintenance pretexts, and emotional peer pleas."
            scenarioIds={["PT01", "PT02", "PT03", "PT04", "PT05"]}
            attempts={first}
          />
        )}

        {/* =====================================================================
            7. IMPERSONATION INVESTIGATION (IV3)
            ===================================================================== */}
        {active === "impersonation" && (
          <ThreatAnalysisPanel
            ivCode="IV3"
            threatName="Impersonation Investigation"
            missionCode="M03"
            description="Empirical research analysis of spoofed lecturer accounts, compromised peer chats, fake disciplinary notices, cloned student society profiles, and deceptive telecom offers."
            scenarioIds={["IM01", "IM02", "IM03", "IM04", "IM05"]}
            attempts={first}
          />
        )}

        {/* =====================================================================
            8. SUPPLEMENTARY ITEMS · USER PRIVACY (DV)
            ===================================================================== */}
        {(active === "supplementary" || active === "privacy-dv") && (
          <UserPrivacyDVSection
            questions={questions}
            sessions={filtered}
          />
        )}

        {/* =====================================================================
            9. GAME PERFORMANCE
            ===================================================================== */}
        {(active === "performance" || active === "game-analytics") && (
          <div className="space-y-6">
            <div className="notice">
              Supplementary educational performance only. Game metrics are separate from User Privacy (the survey DV).
              First-attempt accuracy excludes skips; timing is descriptive and carries no points penalty.
            </div>

            <div className="stats-grid four">
              <Stat
                label="Game Participants"
                value={counts.games}
                detail="At least one recorded first decision"
              />
              <Stat
                label="Recorded Decisions"
                value={first.filter((a) => a.selectedAction !== null).length}
                detail="First attempts across 20 challenges"
              />
              <Stat
                label="Safest Action Rate"
                value={
                  first.filter((a) => a.selectedAction !== null).length
                    ? Math.round(
                        (first.filter((a) => a.correct).length /
                          first.filter((a) => a.selectedAction !== null).length) *
                          100,
                      )
                    : 0
                }
                detail="Percentage of safe/protective first actions"
              />
              <Stat
                label="Skipped Scenarios"
                value={first.filter((a) => a.selectedAction === null).length}
                detail="Recorded skips across challenges"
              />
            </div>

            {/* Performance Across 4 Threat Categories */}
            <div className="card">
              <div className="card-top">
                <h2>Threat Module Performance Comparison</h2>
                <span className="tag">First Attempts Only</span>
              </div>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Threat Module</th>
                      <th>IV Code</th>
                      <th>Evaluations</th>
                      <th>Safest Decisions</th>
                      <th>Accuracy Rate</th>
                      <th>Unsafe Rate</th>
                      <th>Mean Risk (0–4)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {threatSummary.metrics.map((m) => (
                      <tr key={m.threatKey}>
                        <th>{m.threatName}</th>
                        <td><code>{m.primaryIV}</code></td>
                        <td>{m.completedAttempts}</td>
                        <td>{m.completedAttempts - m.unsafeCount}</td>
                        <td>
                          <span className={m.completedAttempts > 0 && 100 - m.unsafeRate > 60 ? "text-emerald font-semibold" : ""}>
                            {m.completedAttempts > 0 ? `${100 - m.unsafeRate}%` : "0%"}
                          </span>
                        </td>
                        <td>
                          <span className={m.unsafeRate > 50 ? "text-red font-semibold" : ""}>
                            {m.unsafeRate}%
                          </span>
                        </td>
                        <td className="font-mono text-cyan">{m.meanPrivacyRisk}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Scenario Difficulty Rankings */}
            <div className="card">
              <div className="card-top">
                <h2>Challenge Difficulty Rankings (Ranked by Error Rate)</h2>
                <span className="tag">All 20 Scenarios</span>
              </div>
              <p className="small-copy">
                Scenarios sorted from highest error rate (most difficult) to lowest error rate.
              </p>
              <div className="table-scroll mt-3">
                <table>
                  <thead>
                    <tr>
                      <th>Rank</th>
                      <th>ID</th>
                      <th>Scenario Title</th>
                      <th>Reviewed</th>
                      <th>Attempted</th>
                      <th>Unsafe Count</th>
                      <th>Error Rate (%)</th>
                      <th>Median Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {missions
                      .flatMap((m) => m.ids)
                      .map((id) => {
                        const a = first.filter((item) => item.scenarioId === id);
                        const attempted = a.filter((item) => item.selectedAction !== null);
                        const unsafe = attempted.filter((item) => item.unsafe === true).length;
                        const errorRate = attempted.length ? (unsafe / attempted.length) * 100 : 0;
                        const times = attempted.map((item) => item.elapsedMs / 1000).sort((x, y) => x - y);
                        const median = times.length
                          ? times[Math.floor(times.length / 2)].toFixed(1) + "s"
                          : "—";
                        return {
                          id,
                          title: SCENARIO_TITLES[id] || id,
                          reviewed: a.length,
                          attempted: attempted.length,
                          unsafe,
                          errorRate,
                          median,
                        };
                      })
                      .sort((a, b) => b.errorRate - a.errorRate)
                      .map((item, idx) => (
                        <tr key={item.id}>
                          <td><strong>#{idx + 1}</strong></td>
                          <td><code>{item.id}</code></td>
                          <td>{item.title}</td>
                          <td>{item.reviewed}</td>
                          <td>{item.attempted}</td>
                          <td>{item.unsafe}</td>
                          <td>
                            <span className={item.errorRate > 50 ? "text-red font-semibold" : ""}>
                              {item.errorRate.toFixed(1)}%
                            </span>
                          </td>
                          <td>{item.median}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* =====================================================================
            10. ORIGINAL RESPONSES (READ-ONLY AUDIT)
            ===================================================================== */}
        {active === "responses" && (
          <div className="space-y-6">
            {/* Top Workspace Stats Banner */}
            <div className="workspace-stat-strip">
              <div className="workspace-stat-card">
                <div className="workspace-stat-header">
                  <span className="workspace-stat-label">Questionnaire Responses</span>
                  <div className="workspace-stat-icon lavender">
                    <Database size={17} />
                  </div>
                </div>
                <div className="workspace-stat-value">{totalSurveyAnswersRecorded}</div>
                <div className="workspace-stat-subtext">
                  <CheckCircle size={12} className="text-emerald" />
                  <span>Immutable survey answers</span>
                </div>
              </div>

              <div className="workspace-stat-card">
                <div className="workspace-stat-header">
                  <span className="workspace-stat-label">Challenge Decisions</span>
                  <div className="workspace-stat-icon lavender">
                    <Gamepad2 size={17} />
                  </div>
                </div>
                <div className="workspace-stat-value">{filteredAuditAttempts.length}</div>
                <div className="workspace-stat-subtext">
                  <CheckCircle size={12} className="text-emerald" />
                  <span>Simulation attempts</span>
                </div>
              </div>

              <div className="workspace-stat-card">
                <div className="workspace-stat-header">
                  <span className="workspace-stat-label">Unique Participants</span>
                  <div className="workspace-stat-icon cyan">
                    <Users size={17} />
                  </div>
                </div>
                <div className="workspace-stat-value">{historyUniqueParticipants}</div>
                <div className="workspace-stat-subtext">
                  <Clock size={12} />
                  <span>Enrolled &amp; consented in study</span>
                </div>
              </div>

              <div className="workspace-stat-card">
                <div className="workspace-stat-header">
                  <span className="workspace-stat-label">Protective Decision Rate</span>
                  <div className="workspace-stat-icon amber">
                    <ShieldCheck size={17} />
                  </div>
                </div>
                <div className="workspace-stat-value">{historySafeDecisionRate}%</div>
                <div className="workspace-stat-subtext">
                  <span>Across all observed simulations</span>
                </div>
              </div>
            </div>

            <div className="card">
              <div className="card-top flex-col sm:flex-row items-start sm:items-center gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="eyebrow text-cyan font-bold flex items-center gap-1">
                      <Lock size={13} /> IMMUTABLE RESEARCH RECORD
                    </span>
                  </div>
                  <h2 className="text-xl font-bold mt-1">Original Participant Responses</h2>
                  <p className="text-xs text-muted mt-1 max-w-3xl leading-relaxed">
                    Secure read-only audit log of raw questionnaire responses and simulation challenge decisions.
                    Original research responses remain immutable and cannot be modified by review screens or scoring adjustments.
                  </p>
                </div>
                <div className="flex items-center gap-3 w-full sm:w-auto justify-between sm:justify-end flex-wrap">
                  <span className="tag shrink-0">
                    {auditViewMode === "participants"
                      ? `${participantAuditGroups.length} Participants`
                      : auditTableType === "survey"
                        ? `${filteredAuditSurveyRows.length} Survey Responses`
                        : `${filteredAuditAttempts.length} Challenge Decisions`}
                  </span>

                  {/* View Mode Switcher */}
                  <div className="view-mode-pill-group w-full sm:w-auto">
                    <button
                      type="button"
                      className={`view-mode-pill-btn ${auditViewMode === "participants" ? "active" : ""}`}
                      onClick={() => setAuditViewMode("participants")}
                      title="Group responses by participant with joined timestamps"
                    >
                      <Users size={13} />
                      <span>By Participant</span>
                    </button>
                    <button
                      type="button"
                      className={`view-mode-pill-btn ${auditViewMode === "table" ? "active" : ""}`}
                      onClick={() => setAuditViewMode("table")}
                      title="Flat audit log table of all responses"
                    >
                      <FileText size={13} />
                      <span>Audit Table</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* View Type Toggle for Table Mode */}
              {auditViewMode === "table" && (
                <div className="pt-3 border-t mt-3 flex items-center justify-between gap-3 flex-wrap">
                  <div className="view-mode-pill-group">
                    <button
                      type="button"
                      className={`view-mode-pill-btn ${auditTableType === "survey" ? "active" : ""}`}
                      onClick={() => {
                        setAuditTableType("survey");
                        setAuditSurveyPage(0);
                      }}
                    >
                      <FileText size={13} />
                      <span>Questionnaire Survey Responses ({filteredAuditSurveyRows.length})</span>
                    </button>
                    <button
                      type="button"
                      className={`view-mode-pill-btn ${auditTableType === "challenges" ? "active" : ""}`}
                      onClick={() => {
                        setAuditTableType("challenges");
                        setAuditPage(0);
                      }}
                    >
                      <Gamepad2 size={13} />
                      <span>Simulation Challenge Decisions ({filteredAuditAttempts.length})</span>
                    </button>
                  </div>
                  <span className="text-xs text-muted">
                    Showing raw {auditTableType === "survey" ? "Likert & demographic entries" : "first-attempt challenge telemetry"}
                  </span>
                </div>
              )}

              {/* Filters for responses */}
              <div className="workspace-toolbar mt-4">
                <div className="workspace-filter-inputs">
                  <div className="workspace-search-box">
                    <Search size={14} />
                    <input
                      type="text"
                      placeholder="Search participant code, scenario, decision..."
                      value={auditSearch}
                      onChange={(e) => {
                        setAuditSearch(e.target.value);
                        setAuditPage(0);
                        setAuditParticipantPage(0);
                      }}
                    />
                  </div>

                  <select
                    className="workspace-select"
                    value={auditIvFilter}
                    onChange={(e) => {
                      setAuditIvFilter(e.target.value);
                      setAuditPage(0);
                    }}
                  >
                    <option value="all">All Variables (IV1–IV4)</option>
                    <option value="IV1">IV1: Phishing</option>
                    <option value="IV2">IV2: Pretexting</option>
                    <option value="IV3">IV3: Impersonation</option>
                    <option value="IV4">IV4: Scams &amp; Links</option>
                  </select>

                  <select
                    className="workspace-select"
                    value={auditSafetyFilter}
                    onChange={(e) => {
                      setAuditSafetyFilter(e.target.value);
                      setAuditPage(0);
                    }}
                  >
                    <option value="all">All Decisions</option>
                    <option value="safe">Protective / Safest Action Only</option>
                    <option value="unsafe">Unsafe / Disclosed Data Only</option>
                  </select>

                  <select
                    className="workspace-select"
                    value={auditCompletionFilter}
                    onChange={(e) => {
                      setAuditCompletionFilter(e.target.value);
                      setAuditPage(0);
                      setAuditParticipantPage(0);
                    }}
                  >
                    <option value="all">All Participants</option>
                    <option value="completed_all">Completed All 20 Challenges Only</option>
                    <option value="partial">In-Progress / Partial Challenges</option>
                  </select>
                </div>

                {auditSearch && (
                  <button
                    type="button"
                    className="button secondary small text-xs w-full sm:w-auto justify-center"
                    onClick={() => {
                      setAuditSearch("");
                      setAuditPage(0);
                      setAuditParticipantPage(0);
                    }}
                  >
                    Clear Search
                  </button>
                )}
              </div>

              {/* -------------------------------------------------------------
                  MODE A: BY PARTICIPANT (JOINED ALL CHALLENGES VIEW)
                  ------------------------------------------------------------- */}
              {auditViewMode === "participants" && (
                <div className="space-y-5 mt-4">
                  {paginatedParticipantGroups.map((group) => {
                    const isExpanded = expandedAuditParticipantId === group.session.id;
                    const visibleChallenges = group.challenges.filter((c) => {
                      if (auditIvFilter !== "all" && c.iv !== auditIvFilter) return false;
                      if (auditSafetyFilter === "safe" && c.isSafe !== true) return false;
                      if (auditSafetyFilter === "unsafe" && c.isSafe !== false) return false;
                      return true;
                    });

                    return (
                      <div key={group.session.id} className="participant-group-card">
                        <div className="participant-group-header">
                          <div className="participant-header-meta flex items-center gap-2 sm:gap-3 flex-wrap">
                            <span className="font-mono font-bold text-sm sm:text-base px-2.5 py-1 rounded bg-surface border text-cyan flex items-center gap-1.5 shrink-0">
                              <UserCheck size={14} />
                              Participant {group.participantId}
                            </span>
                            <span className="tag text-xs shrink-0">
                              {group.status.replaceAll("_", " ")}
                            </span>

                            {/* Joined Research Timestamp */}
                            <span className="text-xs text-muted flex items-center gap-1 bg-surface px-2.5 py-1 rounded border">
                              <Calendar size={12} className="text-cyan shrink-0" />
                              <span>Joined:</span>
                              <strong className="text-foreground">{colomboTime(group.joinedAt)}</strong>
                            </span>

                            {/* Submitted Timestamp */}
                            <span className="text-xs text-muted flex items-center gap-1 bg-surface px-2.5 py-1 rounded border">
                              <Clock size={12} className="shrink-0" />
                              <span>Submitted:</span>
                              <strong className="text-foreground">
                                {group.submittedAt ? colomboTime(group.submittedAt) : "In Progress"}
                              </strong>
                            </span>

                            {/* Duration */}
                            <span className="text-xs text-muted flex items-center gap-1 bg-surface px-2.5 py-1 rounded border">
                              <Timer size={12} className="text-emerald shrink-0" />
                              <span>Duration:</span>
                              <strong className="text-foreground">{group.duration}</strong>
                            </span>
                          </div>

                          <div className="participant-header-actions flex items-center gap-3 w-full sm:w-auto justify-between sm:justify-end mt-2 sm:mt-0 flex-wrap">
                            {/* Survey Responses Badge */}
                            <span
                              className={`text-xs font-bold px-2 py-0.5 rounded-full inline-flex items-center gap-1 ${
                                group.answeredSurveyCount >= 24
                                  ? "bg-emerald/15 text-emerald border border-emerald/30"
                                  : "bg-cyan/15 text-cyan border border-cyan/30"
                              }`}
                            >
                              {group.answeredSurveyCount >= 24 ? (
                                <CheckCircle size={11} />
                              ) : (
                                <FileText size={11} />
                              )}
                              {group.answeredSurveyCount} / 24 Survey
                            </span>

                            {/* 20 Challenges Progress Badge */}
                            <div className="text-left sm:text-right">
                              <span
                                className={`text-xs font-bold px-2 py-0.5 rounded-full inline-flex items-center gap-1 ${
                                  group.totalFinished >= 20
                                    ? "bg-emerald/15 text-emerald border border-emerald/30"
                                    : "bg-cyan/15 text-cyan border border-cyan/30"
                                }`}
                              >
                                {group.totalFinished >= 20 ? (
                                  <CheckCircle size={11} />
                                ) : (
                                  <Clock size={11} />
                                )}
                                {group.totalFinished} / 20 Finished
                              </span>
                              <div className="mini-progress-track w-28 sm:w-28">
                                <div
                                  className={`mini-progress-fill ${
                                    group.totalFinished >= 20 ? "" : "partial"
                                  }`}
                                  style={{
                                    width: `${Math.min(100, (group.totalFinished / 20) * 100)}%`,
                                  }}
                                />
                              </div>
                            </div>

                            <button
                              type="button"
                              className={`button small text-xs shrink-0 flex items-center gap-1.5 transition-colors ${
                                isExpanded ? "primary" : "secondary"
                              }`}
                              onClick={() =>
                                setExpandedAuditParticipantId(
                                  isExpanded ? null : group.session.id,
                                )
                              }
                            >
                              {isExpanded ? (
                                <>
                                  <ChevronUp size={13} />
                                  <span>Collapse</span>
                                </>
                              ) : (
                                <>
                                  <ChevronDown size={13} />
                                  <span>Inspect Responses</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>

                        {/* Summary Pill Bar */}
                        <div className="participant-summary-bar px-4 sm:px-5 py-2.5 bg-surface/50 border-b flex items-center gap-3 sm:gap-4 text-xs flex-wrap">
                          <span className="flex items-center gap-1 text-cyan font-semibold">
                            <FileText size={13} />
                            {group.answeredSurveyCount} / 24 Questions Answered
                          </span>
                          <span className="flex items-center gap-1 text-emerald font-semibold">
                            <ShieldCheck size={13} />
                            {group.safeCount} Safe Decisions
                          </span>
                          <span className="flex items-center gap-1 text-red font-semibold">
                            <AlertTriangle size={13} />
                            {group.unsafeCount} Unsafe Decisions
                          </span>
                          <span className="text-muted">
                            Mean Simulated Privacy Risk:{" "}
                            <strong className="text-foreground font-mono">{group.avgRisk} / 4.0</strong>
                          </span>
                        </div>

                        {/* All Responses (Survey & Challenges) Breakdown */}
                        {isExpanded && (
                          <div className="challenges-container p-3 sm:p-4 bg-surface/20">
                            {/* Inner Subtab Switcher */}
                            <div className="flex items-center justify-between gap-3 mb-4 pb-3 border-b flex-wrap">
                              <div className="view-mode-pill-group">
                                <button
                                  type="button"
                                  className={`view-mode-pill-btn ${
                                    (auditParticipantTab[group.session.id] || (group.totalFinished === 0 && group.answeredSurveyCount > 0 ? "survey" : "challenges")) === "survey"
                                      ? "active"
                                      : ""
                                  }`}
                                  onClick={() =>
                                    setAuditParticipantTab((prev) => ({
                                      ...prev,
                                      [group.session.id]: "survey",
                                    }))
                                  }
                                >
                                  <FileText size={12} />
                                  <span>Questionnaire Responses ({group.answeredSurveyCount} / 24)</span>
                                </button>
                                <button
                                  type="button"
                                  className={`view-mode-pill-btn ${
                                    (auditParticipantTab[group.session.id] || (group.totalFinished === 0 && group.answeredSurveyCount > 0 ? "survey" : "challenges")) === "challenges"
                                      ? "active"
                                      : ""
                                  }`}
                                  onClick={() =>
                                    setAuditParticipantTab((prev) => ({
                                      ...prev,
                                      [group.session.id]: "challenges",
                                    }))
                                  }
                                >
                                  <Gamepad2 size={12} />
                                  <span>Cyber Challenges ({group.totalFinished} / 20)</span>
                                </button>
                              </div>
                              <span className="text-[11px] text-muted">
                                Anonymous Record: <code>{group.participantId}</code>
                              </span>
                            </div>

                            {/* View 1: Survey Responses */}
                            {(auditParticipantTab[group.session.id] || (group.totalFinished === 0 && group.answeredSurveyCount > 0 ? "survey" : "challenges")) === "survey" ? (
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                {questions.map((q) => {
                                  const ans = group.session.answers?.[q.id];
                                  const opt = q.options.find((o) => o.code === ans?.value);
                                  const isAnswered = ans?.status === "answered" && ans?.value !== null;
                                  const isSkipped = ans?.status === "skipped";

                                  return (
                                    <div
                                      key={q.id}
                                      className="p-3 rounded-lg border bg-surface/50 flex flex-col justify-between text-xs space-y-2"
                                    >
                                      <div>
                                        <div className="flex items-center justify-between gap-1 mb-1">
                                          <div className="flex items-center gap-1.5">
                                            <span className="font-mono font-bold text-cyan">{q.id}</span>
                                            <span className="tag text-[10px] py-0 px-1.5">{q.variable}</span>
                                          </div>
                                          <span
                                            className={`badge-status-tag text-[10px] py-0 px-1.5 ${
                                              isAnswered
                                                ? "unlocked"
                                                : isSkipped
                                                  ? "locked bg-amber/15 text-amber border-amber/30"
                                                  : "bg-slate-200/50 text-muted"
                                            }`}
                                          >
                                            {isAnswered ? "Answered" : isSkipped ? "Skipped" : "Not Answered"}
                                          </span>
                                        </div>
                                        <p className="font-medium text-foreground text-[11.5px] leading-snug line-clamp-2" title={q.text}>
                                          {q.text}
                                        </p>
                                      </div>
                                      <div className="pt-2 border-t flex items-center justify-between text-[11px]">
                                        <span className="text-muted truncate max-w-[70%]" title={opt?.label || "—"}>
                                          {opt ? opt.label : isSkipped ? "Skipped by participant" : "Not answered"}
                                        </span>
                                        {isAnswered && (
                                          <code className="px-1.5 py-0.5 rounded bg-surface border font-mono text-[10px]">
                                            Val: {ans?.value}
                                          </code>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            ) : (
                              /* View 2: Challenges Grid */
                              <div className="challenges-grid">
                                {visibleChallenges.map((ch) => (
                                  <div
                                    key={ch.id}
                                    className={`challenge-decision-card ${
                                      ch.status === "pending"
                                        ? "pending"
                                        : ch.isSafe
                                          ? "safe"
                                          : "unsafe"
                                    }`}
                                  >
                                    <div>
                                      <div className="challenge-card-header flex items-start justify-between gap-2 flex-wrap">
                                        <div className="flex items-center gap-2 flex-wrap">
                                          <span className="challenge-id-badge">{ch.id}</span>
                                          <span className="tag text-[10px] py-0.5 px-2">
                                            {ch.iv} · {ch.missionName}
                                          </span>
                                        </div>

                                        {ch.status === "completed" ? (
                                          ch.isSafe ? (
                                            <span className="badge-status-tag unlocked text-[10.5px]">
                                              <ShieldCheck size={11} /> Protective
                                            </span>
                                          ) : (
                                            <span className="badge-status-tag locked text-[10.5px] bg-red/15 text-red border-red/30">
                                              <AlertTriangle size={11} /> Unsafe
                                            </span>
                                          )
                                        ) : (
                                          <span className="text-[10.5px] text-muted italic">
                                            Not Attempted
                                          </span>
                                        )}
                                      </div>

                                      <h4 className="challenge-title-text">{ch.title}</h4>

                                      {ch.status === "completed" ? (
                                        <div className="challenge-action-quote mt-2.5">
                                          <span className="text-[10px] uppercase font-bold text-muted block mb-1">
                                            Participant Chosen Action:
                                          </span>
                                          <span>&ldquo;{ch.selectedAction}&rdquo;</span>
                                          {!ch.isSafe && ch.disclosedCategory && ch.disclosedCategory !== "None" && (
                                            <span className="text-[11px] text-red font-semibold block mt-1.5">
                                              ⚠️ Compromised Data: {ch.disclosedCategory}
                                            </span>
                                          )}
                                        </div>
                                      ) : (
                                        <p className="text-xs text-muted italic mt-2">
                                          No attempt recorded for this scenario yet.
                                        </p>
                                      )}
                                    </div>

                                    <div className="challenge-card-footer flex items-center justify-between gap-2 flex-wrap text-[11px] sm:text-xs">
                                      <span>
                                        Risk Score:{" "}
                                        <strong className="font-mono text-foreground">
                                          {ch.riskScore !== null ? `${ch.riskScore} / 4` : "—"}
                                        </strong>
                                      </span>
                                      <span>
                                        Elapsed:{" "}
                                        <strong className="text-foreground">
                                          {ch.elapsedSec !== null ? `${ch.elapsedSec}s` : "—"}
                                        </strong>
                                      </span>
                                      <span>{colomboTime(ch.createdAt)}</span>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {!participantAuditGroups.length && (
                    <div className="card text-center p-8 border-dashed mt-4">
                      <Users size={32} className="mx-auto text-cyan mb-2 opacity-50" />
                      <p className="font-semibold text-foreground text-sm">No participant responses match the selected criteria</p>
                      <p className="text-xs text-muted mt-1 max-w-sm mx-auto">
                        Try adjusting your filters or search terms to inspect previous participants.
                      </p>
                      {(auditSearch || auditCompletionFilter !== "all" || auditIvFilter !== "all" || auditSafetyFilter !== "all") && (
                        <button
                          type="button"
                          className="button secondary small text-xs mt-3 mx-auto"
                          onClick={() => {
                            setAuditSearch("");
                            setAuditCompletionFilter("all");
                            setAuditIvFilter("all");
                            setAuditSafetyFilter("all");
                            setAuditPage(0);
                            setAuditParticipantPage(0);
                          }}
                        >
                          Reset All Filters
                        </button>
                      )}
                    </div>
                  )}

                  {/* Pagination for Participants view */}
                  <div className="pagination flex items-center justify-between gap-2 mt-4 flex-wrap">
                    <button
                      className="button secondary small text-xs"
                      disabled={auditParticipantPage === 0}
                      onClick={() => setAuditParticipantPage(auditParticipantPage - 1)}
                    >
                      Previous
                    </button>
                    <span className="text-xs text-muted">
                      Page <strong>{auditParticipantPage + 1}</strong> of{" "}
                      <strong>{Math.max(1, Math.ceil(participantAuditGroups.length / participantPageSize))}</strong>
                      {participantAuditGroups.length > 0 && (
                        <>
                          <span className="mx-2 opacity-40">·</span>
                          Showing {auditParticipantPage * participantPageSize + 1}–
                          {Math.min(
                            participantAuditGroups.length,
                            (auditParticipantPage + 1) * participantPageSize,
                          )}{" "}
                          of {participantAuditGroups.length} participants
                        </>
                      )}
                    </span>
                    <button
                      className="button secondary small text-xs"
                      disabled={(auditParticipantPage + 1) * participantPageSize >= participantAuditGroups.length}
                      onClick={() => setAuditParticipantPage(auditParticipantPage + 1)}
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}

              {/* -------------------------------------------------------------
                  MODE B: ALL DECISIONS FLAT AUDIT LOG TABLE
                  ------------------------------------------------------------- */}
              {auditViewMode === "table" && (
                <>
                  <div className="table-mobile-hint">
                    <ArrowRight size={13} className="text-cyan animate-pulse shrink-0" />
                    <span>Swipe horizontally to view all columns</span>
                  </div>

                  {auditTableType === "survey" ? (
                    <>
                      <div
                        className="table-scroll mt-2 sm:mt-4"
                        tabIndex={0}
                        role="region"
                        aria-label="Original questionnaire survey responses table"
                      >
                        <table>
                          <thead>
                            <tr>
                              <th className="sticky-col-header">Participant Code</th>
                              <th>Joined Research</th>
                              <th>Question ID</th>
                              <th>Section / Variable</th>
                              <th>Question Text</th>
                              <th>Selected Response</th>
                              <th>Raw Value</th>
                              <th>Status</th>
                              <th>Recorded Time</th>
                            </tr>
                          </thead>
                          <tbody>
                            {paginatedAuditSurveyRows.map((item, idx) => (
                              <tr key={`${item.participantId}-${item.questionId}-${idx}`}>
                                <td className="sticky-col-cell">
                                  <code>{item.participantId}</code>
                                </td>
                                <td className="text-xs text-muted whitespace-nowrap">
                                  {colomboTime(item.joinedAt)}
                                </td>
                                <td>
                                  <code>{item.questionId}</code>
                                </td>
                                <td>
                                  <span className="tag small">{item.section}: {item.role}</span>
                                </td>
                                <td className="text-xs font-medium max-w-xs truncate" title={item.questionText}>
                                  {item.questionText}
                                </td>
                                <td className="text-xs max-w-sm truncate" title={item.selectedOptionLabel}>
                                  {item.selectedOptionLabel}
                                </td>
                                <td className="font-mono text-xs">
                                  {item.rawValue !== null ? item.rawValue : "—"}
                                </td>
                                <td>
                                  <span
                                    className={`badge-status-tag text-[11px] py-0.5 px-1.5 ${
                                      item.answerStatus === "answered"
                                        ? "unlocked"
                                        : item.answerStatus === "skipped"
                                          ? "locked bg-amber/15 text-amber border-amber/30"
                                          : "bg-slate-200/50 text-muted"
                                    }`}
                                  >
                                    {item.answerStatus.replace("_", " ")}
                                  </span>
                                </td>
                                <td className="text-xs text-muted whitespace-nowrap">
                                  {colomboTime(item.timestamp)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      {!filteredAuditSurveyRows.length && (
                        <p className="empty-copy">No questionnaire survey responses found matching criteria.</p>
                      )}

                      {/* Survey Audit Pagination */}
                      <div className="pagination flex items-center justify-between gap-2 mt-4 flex-wrap">
                        <button
                          className="button secondary small"
                          disabled={auditSurveyPage === 0}
                          onClick={() => setAuditSurveyPage(auditSurveyPage - 1)}
                        >
                          Previous
                        </button>
                        <span className="text-xs text-muted">
                          Page {auditSurveyPage + 1} of{" "}
                          {Math.max(1, Math.ceil(filteredAuditSurveyRows.length / auditSurveyPageSize))}
                        </span>
                        <button
                          className="button secondary small"
                          disabled={(auditSurveyPage + 1) * auditSurveyPageSize >= filteredAuditSurveyRows.length}
                          onClick={() => setAuditSurveyPage(auditSurveyPage + 1)}
                        >
                          Next
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div
                        className="table-scroll mt-2 sm:mt-4"
                        tabIndex={0}
                        role="region"
                        aria-label="Original participant simulation challenge decisions table"
                      >
                        <table>
                          <thead>
                            <tr>
                              <th className="sticky-col-header">Participant Code</th>
                              <th>Joined Research</th>
                              <th>Scenario ID</th>
                              <th>Scenario Title</th>
                              <th>Threat Variable</th>
                              <th>Decision Selected</th>
                              <th>Safety Status</th>
                              <th>Risk Score (0–4)</th>
                              <th>Elapsed</th>
                              <th>Recorded Time</th>
                            </tr>
                          </thead>
                          <tbody>
                            {paginatedAuditAttempts.map((item, idx) => (
                              <tr key={`${item.participantId}-${item.scenarioId}-${idx}`}>
                                <td className="sticky-col-cell">
                                  <code>{item.participantId}</code>
                                </td>
                                <td className="text-xs text-muted whitespace-nowrap">
                                  {colomboTime(item.joinedAt)}
                                </td>
                                <td>
                                  <code>{item.scenarioId}</code>
                                </td>
                                <td className="text-xs font-medium">{item.scenarioTitle}</td>
                                <td>
                                  <span className="tag small">{item.primaryIV}</span>
                                </td>
                                <td className="text-xs max-w-sm truncate" title={item.selectedAction}>
                                  {item.selectedAction}
                                </td>
                                <td>
                                  {item.unsafe ? (
                                    <span className="badge-status-tag locked text-[11px] py-0.5 px-1.5 bg-red/15 text-red border-red/30">
                                      Unsafe
                                    </span>
                                  ) : (
                                    <span className="badge-status-tag unlocked text-[11px] py-0.5 px-1.5">
                                      Protective
                                    </span>
                                  )}
                                </td>
                                <td className="font-mono text-xs">{item.privacyRiskScore}</td>
                                <td className="text-xs">{(item.elapsedMs / 1000).toFixed(1)}s</td>
                                <td className="text-xs text-muted whitespace-nowrap">
                                  {colomboTime(item.timestamp)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      {!filteredAuditAttempts.length && (
                        <p className="empty-copy">No simulation challenge decisions found matching criteria.</p>
                      )}

                      {/* Audit Pagination */}
                      <div className="pagination flex items-center justify-between gap-2 mt-4 flex-wrap">
                        <button
                          className="button secondary small"
                          disabled={auditPage === 0}
                          onClick={() => setAuditPage(auditPage - 1)}
                        >
                          Previous
                        </button>
                        <span className="text-xs text-muted">
                          Page {auditPage + 1} of{" "}
                          {Math.max(1, Math.ceil(filteredAuditAttempts.length / auditPageSize))}
                        </span>
                        <button
                          className="button secondary small"
                          disabled={(auditPage + 1) * auditPageSize >= filteredAuditAttempts.length}
                          onClick={() => setAuditPage(auditPage + 1)}
                        >
                          Next
                        </button>
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {/* =====================================================================
            11. EXPORT RESEARCH DATA
            ===================================================================== */}
        {active === "exports" && (
          <div className="space-y-6">
            <div className="export-grid">
              {exportKinds.map((kind) => {
                const exportMeta: Record<
                  ExportKind,
                  { filename: string; description: string }
                > = {
                  responses: {
                    filename: "Responses.csv",
                    description:
                      "Clean wide dataset: one submitted participant per row with participant code, Colombo/UTC timestamp, and Q1–Q25 responses.",
                  },
                  "game-attempts": {
                    filename: "game-attempts.csv",
                    description:
                      "Learning attempts and replays, kept separate from baseline responses. Includes versions, elapsed time, and first-attempt points.",
                  },
                  "threat-metrics": {
                    filename: "threat-metrics.csv",
                    description:
                      "Participant-level simulated privacy risk scores and unsafe decision rates across IV1–IV5 threat modules.",
                  },
                  "question-summary": {
                    filename: "question-summary.csv",
                    description: `Option counts, valid-response percentages, valid n, missing n, and active filters for all ${questions.length} questions.`,
                  },
                  codebook: {
                    filename: "codebook.csv",
                    description:
                      "The complete instrument, option order and codes, measurement levels, and missing-value rules.",
                  },
                };
                const item = exportMeta[kind];
                return (
                  <div className="card" key={kind}>
                    <span className="icon-tile lavender">
                      <Download size={23} />
                    </span>
                    <h2>{item.filename}</h2>
                    <p>{item.description}</p>
                    <a
                      className="button secondary"
                      href={
                        "/api/" +
                        (demo ? "demo" : "admin") +
                        "/export?kind=" +
                        kind +
                        (query ? "&" + query : "")
                      }
                    >
                      Download CSV
                    </a>
                  </div>
                );
              })}
            </div>

            <div className="card prose">
              <h2>Built for Transparent Academic Analysis</h2>
              <p>
                Exports use UTF-8 with a BOM for Excel, quoted text, numeric code columns,
                and formula-injection protection for text. Active filters are recorded in each data export.
                Withdrawn records, unsubmitted drafts, and practice-only sessions are excluded.
              </p>
              <p>
                No internal auth IDs, session tokens, or withdrawal secrets are exported. Baseline and game data remain separate;
                join by participant_code only when your research analysis plan calls for it.
              </p>
            </div>
          </div>
        )}

        {/* =====================================================================
            12. SUBMISSION HISTORY
            ===================================================================== */}
        {active === "history" && (
          <div className="space-y-6">
            {/* Summary Stat Strip */}
            <div className="workspace-stat-strip">
              <div className="workspace-stat-card">
                <div className="workspace-stat-header">
                  <span className="workspace-stat-label">Total Participants Enrolled</span>
                  <div className="workspace-stat-icon cyan">
                    <Users size={17} />
                  </div>
                </div>
                <div className="workspace-stat-value">{historyUniqueParticipants}</div>
                <div className="workspace-stat-subtext">
                  <Clock size={12} className="text-cyan" />
                  <span>Joined &amp; consented in research</span>
                </div>
              </div>

              <div className="workspace-stat-card">
                <div className="workspace-stat-header">
                  <span className="workspace-stat-label">Completed Submissions</span>
                  <div className="workspace-stat-icon emerald">
                    <CheckCircle2 size={17} />
                  </div>
                </div>
                <div className="workspace-stat-value">{historySubmitted.length}</div>
                <div className="workspace-stat-subtext">
                  <span>
                    {historyUniqueParticipants > 0
                      ? Math.round((historySubmitted.length / historyUniqueParticipants) * 100)
                      : 0}
                    % submission conversion
                  </span>
                </div>
              </div>

              <div className="workspace-stat-card">
                <div className="workspace-stat-header">
                  <span className="workspace-stat-label">Finished All 20 Challenges</span>
                  <div className="workspace-stat-icon lavender">
                    <Gamepad2 size={17} />
                  </div>
                </div>
                <div className="workspace-stat-value">{historyAllCompletedCount}</div>
                <div className="workspace-stat-subtext">
                  <span>
                    {historyUniqueParticipants > 0
                      ? Math.round((historyAllCompletedCount / historyUniqueParticipants) * 100)
                      : 0}
                    % completed all 4 missions
                  </span>
                </div>
              </div>

              <div className="workspace-stat-card">
                <div className="workspace-stat-header">
                  <span className="workspace-stat-label">Avg Safe Decision Rate</span>
                  <div className="workspace-stat-icon amber">
                    <ShieldCheck size={17} />
                  </div>
                </div>
                <div className="workspace-stat-value">{historySafeDecisionRate}%</div>
                <div className="workspace-stat-subtext">
                  <span>Overall protective choices</span>
                </div>
              </div>

              <div className="workspace-stat-card">
                <div className="workspace-stat-header">
                  <span className="workspace-stat-label">Avg Session Duration</span>
                  <div className="workspace-stat-icon rose">
                    <Timer size={17} />
                  </div>
                </div>
                <div className="workspace-stat-value">{historyAvgDurationStr}</div>
                <div className="workspace-stat-subtext">
                  <span>From join to submission</span>
                </div>
              </div>
            </div>

            <div className="card">
              <div className="card-top">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="eyebrow text-cyan font-bold flex items-center gap-1">
                      <History size={13} /> PARTICIPANT AUDIT TIMELINE
                    </span>
                  </div>
                  <h2 className="text-xl font-bold mt-1">Participant Submission History</h2>
                  <p className="text-sm opacity-80 mt-1">
                    {historySessions.length} matching{" "}
                    {historySessions.length === 1 ? "record" : "records"} ·{" "}
                    {historySubmitted.length} total{" "}
                    {historySubmitted.length === 1 ? "submission" : "submissions"}{" "}
                    from {historyUniqueParticipants} unique{" "}
                    {historyUniqueParticipants === 1 ? "participant" : "participants"}
                  </p>
                </div>
                <span className="tag">Times in Asia/Colombo</span>
              </div>

              {/* Toolbar & Filters */}
              <div className="workspace-toolbar mt-4">
                <div className="workspace-filter-inputs">
                  <div className="workspace-search-box">
                    <Search size={14} />
                    <input
                      type="text"
                      placeholder="Search participant code or ID..."
                      value={historySearch}
                      onChange={(e) => {
                        setHistorySearch(e.target.value);
                        setHistoryPage(0);
                      }}
                    />
                    {historySearch && (
                      <button
                        type="button"
                        onClick={() => {
                          setHistorySearch("");
                          setHistoryPage(0);
                        }}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-foreground p-0.5"
                        title="Clear search"
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>

                  <select
                    className="workspace-select"
                    value={historyStatusFilter}
                    onChange={(e) => {
                      setHistoryStatusFilter(e.target.value);
                      setHistoryPage(0);
                    }}
                  >
                    <option value="all">All Participation Statuses</option>
                    <option value="submitted_complete">Submitted Complete</option>
                    <option value="submitted_with_missing">Submitted with Missing</option>
                    <option value="draft">In-Progress / Draft</option>
                  </select>

                  <select
                    className="workspace-select"
                    value={historyChallengeFilter}
                    onChange={(e) => {
                      setHistoryChallengeFilter(e.target.value);
                      setHistoryPage(0);
                    }}
                  >
                    <option value="all">All Challenge Progress</option>
                    <option value="completed_all">Completed All 20 Challenges</option>
                    <option value="partial">Partial Challenges (&lt; 20)</option>
                  </select>

                  {(historySearch || historyStatusFilter !== "all" || historyChallengeFilter !== "all") && (
                    <button
                      type="button"
                      className="button secondary small text-xs flex items-center gap-1.5 h-[38px] px-3"
                      onClick={() => {
                        setHistorySearch("");
                        setHistoryStatusFilter("all");
                        setHistoryChallengeFilter("all");
                        setHistoryPage(0);
                      }}
                    >
                      <RotateCcw size={12} />
                      <span>Reset Filters</span>
                    </button>
                  )}
                </div>

                <div className="text-xs text-muted font-mono flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-card-bg border border-border shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-cyan inline-block" />
                  <span>
                    Showing <strong>{historySessions.length}</strong>{" "}
                    {historySessions.length === 1 ? "record" : "records"}
                  </span>
                </div>
              </div>

              <div className="table-mobile-hint">
                <ArrowRight size={13} className="text-cyan animate-pulse shrink-0" />
                <span>Swipe horizontally to inspect participant dossier, timestamps &amp; actions</span>
              </div>
              <div
                className="table-scroll mt-2 sm:mt-3"
                tabIndex={0}
                role="region"
                aria-label="Submission history table"
              >
                <table>
                  <thead>
                    <tr>
                      <th className="sticky-col-header">Participant</th>
                      <th>Status</th>
                      <th>Submitted &amp; Duration</th>
                      <th>Challenges (20)</th>
                      <th title="Questions Q1–Q4 and Q6–Q25">Survey ({questions.length})</th>
                      <th>Risk Level</th>
                      <th className="text-right pr-4">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginatedHistorySessions.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="text-center py-10 text-muted">
                          <div className="flex flex-col items-center justify-center gap-2">
                            <Users size={28} className="opacity-40" />
                            <p className="text-sm font-medium">
                              No participant submission records match your filters.
                            </p>
                            {(historySearch ||
                              historyStatusFilter !== "all" ||
                              historyChallengeFilter !== "all") && (
                              <button
                                type="button"
                                className="button secondary small text-xs mt-1"
                                onClick={() => {
                                  setHistorySearch("");
                                  setHistoryStatusFilter("all");
                                  setHistoryChallengeFilter("all");
                                  setHistoryPage(0);
                                }}
                              >
                                Reset Filters
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ) : (
                      paginatedHistorySessions.map((s) => {
                        const rowKey = s.submissionId ?? s.id;
                        const isRowExpanded = expandedParticipantId === rowKey;
                        const challenges = getParticipantChallenges(s);
                        const completedCount = challenges.filter(
                          (c) => c.status === "completed",
                        ).length;
                        const safeCount = challenges.filter(
                          (c) => c.status === "completed" && c.isSafe,
                        ).length;
                        const unsafeCount = challenges.filter(
                          (c) => c.status === "completed" && c.isSafe === false,
                        ).length;
                        const totalSurveyQuestions = questions.length;
                        const answeredSurveyCount = questions.filter(
                          (q) => s.answers?.[q.id]?.status === "answered" && s.answers?.[q.id]?.value !== null,
                        ).length;

                        const duration = formatDuration(s.createdAt, s.submittedAt);
                        const avgRisk = completedCount
                          ? (
                              challenges
                                .filter((c) => c.status === "completed")
                                .reduce(
                                  (sum, c) => sum + (c.riskScore ?? 0),
                                  0,
                                ) / completedCount
                            ).toFixed(2)
                          : "—";

                        const numRisk = parseFloat(avgRisk);
                        const isLowRisk = !isNaN(numRisk) && numRisk < 1.5;
                        const isMedRisk =
                          !isNaN(numRisk) && numRisk >= 1.5 && numRisk <= 2.5;

                        return (
                          <Fragment key={rowKey}>
                            <tr
                              className={`group transition-colors cursor-pointer ${
                                isRowExpanded
                                  ? "bg-cyan/[0.04]"
                                  : "hover:bg-surface/50"
                              }`}
                              onClick={() =>
                                setExpandedParticipantId(
                                  isRowExpanded ? null : rowKey,
                                )
                              }
                            >
                              <td className="sticky-col-cell">
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    className={`p-1 rounded transition-colors ${
                                      isRowExpanded
                                        ? "text-cyan bg-cyan/10"
                                        : "text-muted hover:text-cyan hover:bg-surface"
                                    }`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setExpandedParticipantId(
                                        isRowExpanded ? null : rowKey,
                                      );
                                    }}
                                    title={
                                      isRowExpanded
                                        ? "Close participant dossier"
                                        : "Inspect participant dossier"
                                    }
                                  >
                                    {isRowExpanded ? (
                                      <ChevronUp size={14} className="text-cyan" />
                                    ) : (
                                      <ChevronDown size={14} />
                                    )}
                                  </button>
                                  <span className="font-mono font-bold text-xs px-2 py-0.5 rounded bg-surface border border-border/70 text-foreground">
                                    {s.code || s.participantId || s.id.slice(0, 8)}
                                  </span>
                                </div>
                              </td>

                              <td>
                                {s.status === "submitted_complete" ? (
                                  <span className="tag text-[11px] border-emerald/30 text-emerald bg-emerald/5 inline-flex items-center gap-1">
                                    <CheckCircle size={11} /> Completed
                                  </span>
                                ) : s.status === "submitted_with_missing" ? (
                                  <span className="tag text-[11px] border-amber/30 text-amber bg-amber/5 inline-flex items-center gap-1">
                                    <AlertTriangle size={11} /> Missing Items
                                  </span>
                                ) : (
                                  <span className="tag text-[11px] border-cyan/30 text-cyan bg-cyan/5 inline-flex items-center gap-1">
                                    <Clock size={11} /> In Progress
                                  </span>
                                )}
                              </td>

                              <td className="whitespace-nowrap">
                                <div className="flex flex-col gap-0.5">
                                  {s.submittedAt ? (
                                    <>
                                      <strong className="text-xs text-foreground font-mono">
                                        {colomboTime(s.submittedAt)}
                                      </strong>
                                      <span className="text-[11px] text-muted flex items-center gap-1.5">
                                        <Timer
                                          size={11}
                                          className="text-emerald"
                                        />
                                        <span className="text-emerald font-semibold font-mono">
                                          {duration}
                                        </span>
                                        <span className="opacity-40">·</span>
                                        <span>
                                          Joined {colomboTime(s.createdAt)}
                                        </span>
                                      </span>
                                    </>
                                  ) : (
                                    <>
                                      <span className="text-xs text-muted italic flex items-center gap-1">
                                        <Clock size={11} /> In Progress / Draft
                                      </span>
                                      <span className="text-[11px] text-muted">
                                        Joined {colomboTime(s.createdAt)}
                                      </span>
                                    </>
                                  )}
                                </div>
                              </td>

                              {/* All 20 Challenges Progress */}
                              <td>
                                <div className="w-32">
                                  <div className="flex items-center justify-between text-xs font-bold mb-1">
                                    <span
                                      className={
                                        completedCount >= 20
                                          ? "text-emerald"
                                          : "text-cyan"
                                      }
                                    >
                                      {completedCount} / 20
                                    </span>
                                    <span className="text-[10px] text-muted font-normal">
                                      {completedCount >= 20
                                        ? "All Done"
                                        : `${Math.round((completedCount / 20) * 100)}%`}
                                    </span>
                                  </div>
                                  <div className="mini-progress-track">
                                    <div
                                      className={`mini-progress-fill ${
                                        completedCount >= 20 ? "" : "partial"
                                      }`}
                                      style={{
                                        width: `${Math.min(100, (completedCount / 20) * 100)}%`,
                                      }}
                                    />
                                  </div>
                                </div>
                              </td>

                              {/* Survey Responses */}
                              <td>
                                <div className="flex flex-col">
                                  <span className="text-xs font-mono font-medium">
                                    <strong>{answeredSurveyCount}</strong> / {totalSurveyQuestions}
                                  </span>
                                  <span className="text-[10px] text-muted mt-0.5">
                                    {answeredSurveyCount === totalSurveyQuestions ? (
                                      <span className="text-emerald">
                                        All {totalSurveyQuestions} answered
                                      </span>
                                    ) : (
                                      `${totalSurveyQuestions - answeredSurveyCount} missing`
                                    )}
                                  </span>
                                </div>
                              </td>

                              {/* Simulated Risk Score */}
                              <td>
                                <div className="flex flex-col gap-1">
                                  <div className="flex items-center gap-1 font-mono text-xs">
                                    <strong className="text-foreground">
                                      {avgRisk}
                                    </strong>
                                    <span className="text-[10px] text-muted">
                                      / 4
                                    </span>
                                  </div>
                                  {completedCount > 0 && !isNaN(numRisk) && (
                                    <span
                                      className={`text-[9.5px] font-semibold px-1.5 py-0.2 rounded w-fit uppercase tracking-wider ${
                                        isLowRisk
                                          ? "text-emerald bg-emerald/10 border border-emerald/20"
                                          : isMedRisk
                                            ? "text-amber bg-amber/10 border border-amber/20"
                                            : "text-red bg-red/10 border border-red/20"
                                      }`}
                                    >
                                      {isLowRisk
                                        ? "Low Risk"
                                        : isMedRisk
                                          ? "Moderate"
                                          : "High Risk"}
                                    </span>
                                  )}
                                </div>
                              </td>

                              {/* Actions */}
                              <td className="whitespace-nowrap text-right pr-4">
                                <div
                                  className="flex items-center justify-end gap-2"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    className={`button small text-xs flex items-center gap-1 py-1 px-2.5 transition-all ${
                                      isRowExpanded
                                        ? "bg-cyan text-white border-cyan shadow-sm"
                                        : "secondary"
                                    }`}
                                    onClick={() =>
                                      setExpandedParticipantId(
                                        isRowExpanded ? null : rowKey,
                                      )
                                    }
                                  >
                                    {isRowExpanded ? (
                                      <>
                                        <ChevronUp size={12} />
                                        <span>Close Dossier</span>
                                      </>
                                    ) : (
                                      <>
                                        <Eye size={12} />
                                        <span>Inspect Dossier</span>
                                      </>
                                    )}
                                  </button>
                                </div>
                              </td>
                            </tr>

                            {/* INLINE DOSSIER DRAWER UNDER THE PARTICIPANT ROW */}
                            {isRowExpanded && (
                              <tr key={`${rowKey}-dossier`} className="bg-surface/40">
                                <td colSpan={7} className="p-0 border-b border-border">
                                  <div className="p-3 sm:p-5 border-t border-cyan/30 bg-card-bg/60">
                                    {/* Dossier Header */}
                                    <div className="flex items-start sm:items-center justify-between pb-3 mb-4 border-b border-border flex-wrap gap-2.5">
                                      <div className="flex items-center gap-2.5">
                                        <div className="w-8 h-8 rounded-lg bg-cyan/10 border border-cyan/30 flex items-center justify-center text-cyan shrink-0">
                                          <UserCheck size={16} />
                                        </div>
                                        <div>
                                          <div className="flex items-center gap-2 flex-wrap">
                                            <h3 className="font-bold text-sm text-foreground">
                                              Participant Dossier:{" "}
                                              <span className="font-mono text-cyan">
                                                {s.code || s.participantId || s.id}
                                              </span>
                                            </h3>
                                            <span
                                              className={`tag text-[10px] py-0.5 px-2 ${
                                                s.status === "submitted_complete"
                                                  ? "border-emerald/30 text-emerald"
                                                  : "border-cyan/30 text-cyan"
                                              }`}
                                            >
                                              {s.status.replaceAll("_", " ")}
                                            </span>
                                          </div>
                                          <p className="text-xs text-muted mt-0.5 truncate max-w-xs sm:max-w-none">
                                            Submission ID:{" "}
                                            <code className="font-mono">{rowKey}</code>
                                          </p>
                                        </div>
                                      </div>

                                      <button
                                        type="button"
                                        className="button secondary small text-xs flex items-center gap-1 py-1 px-2.5 shrink-0"
                                        onClick={() => setExpandedParticipantId(null)}
                                      >
                                        <X size={12} />
                                        <span>Close Dossier</span>
                                      </button>
                                    </div>

                                    {/* Dossier Meta Stats Grid */}
                                    <div className="dossier-header-grid">
                                      <div className="dossier-meta-item">
                                        <span className="dossier-meta-label">
                                          Joined Research
                                        </span>
                                        <span className="dossier-meta-value text-xs font-mono">
                                          <Calendar size={13} className="text-cyan" />
                                          {colomboTime(s.createdAt)}
                                        </span>
                                      </div>

                                      <div className="dossier-meta-item">
                                        <span className="dossier-meta-label">
                                          Submitted Baseline
                                        </span>
                                        <span className="dossier-meta-value text-xs font-mono">
                                          <Clock size={13} />
                                          {s.submittedAt
                                            ? colomboTime(s.submittedAt)
                                            : "In Progress"}
                                        </span>
                                      </div>

                                      <div className="dossier-meta-item">
                                        <span className="dossier-meta-label">
                                          Active Session Duration
                                        </span>
                                        <span className="dossier-meta-value text-xs font-mono text-emerald">
                                          <Timer size={13} />
                                          {duration}
                                        </span>
                                      </div>

                                      <div className="dossier-meta-item">
                                        <span className="dossier-meta-label">
                                          Challenges Completed
                                        </span>
                                        <span className="dossier-meta-value text-xs font-mono">
                                          <Gamepad2 size={13} />
                                          {completedCount} / 20 (
                                          {Math.round((completedCount / 20) * 100)}%)
                                        </span>
                                      </div>

                                      <div className="dossier-meta-item">
                                        <span className="dossier-meta-label">
                                          Protective Decisions
                                        </span>
                                        <span className="dossier-meta-value text-xs text-emerald">
                                          <ShieldCheck size={13} />
                                          {safeCount} Safe · {unsafeCount} Unsafe
                                        </span>
                                      </div>

                                      <div className="dossier-meta-item">
                                        <span className="dossier-meta-label">
                                          Simulated Risk Score
                                        </span>
                                        <span className="dossier-meta-value text-xs font-mono">
                                          <ShieldAlert
                                            size={13}
                                            className="text-amber"
                                          />
                                          {avgRisk} / 4.00
                                        </span>
                                      </div>
                                    </div>

                                    {/* Tabs between All 20 Challenges and Survey Responses */}
                                    <div className="dossier-nav-tabs">
                                      <button
                                        type="button"
                                        className={`dossier-tab-btn ${
                                          historyDetailTab === "challenges"
                                            ? "active"
                                            : ""
                                        }`}
                                        onClick={() =>
                                          setHistoryDetailTab("challenges")
                                        }
                                      >
                                        <Gamepad2 size={14} />
                                        <span>
                                          All 20 Challenges &amp; Decisions (
                                          {completedCount} / 20)
                                        </span>
                                      </button>

                                      <button
                                        type="button"
                                        className={`dossier-tab-btn ${
                                          historyDetailTab === "survey" ? "active" : ""
                                        }`}
                                        onClick={() => setHistoryDetailTab("survey")}
                                      >
                                        <FileText size={14} />
                                        <span>
                                          Baseline Survey Responses (
                                          {answeredSurveyCount} / {totalSurveyQuestions})
                                        </span>
                                      </button>
                                    </div>

                                    {/* TAB 1: ALL 20 CHALLENGES */}
                                    {historyDetailTab === "challenges" && (
                                      <div className="space-y-4">
                                        {/* IV mission filter buttons */}
                                        <div className="flex items-center gap-1.5 flex-wrap pb-1">
                                          {[
                                            { id: "all", label: "All 20 Challenges" },
                                            { id: "IV1", label: "IV1 · Phishing (5)" },
                                            { id: "IV2", label: "IV2 · Pretexting (5)" },
                                            {
                                              id: "IV3",
                                              label: "IV3 · Impersonation (5)",
                                            },
                                            {
                                              id: "IV4",
                                              label: "IV4 · Scams & Links (5)",
                                            },
                                          ].map((tab) => (
                                            <button
                                              key={tab.id}
                                              type="button"
                                              className={`text-xs px-3 py-1 rounded-full border transition-colors ${
                                                historyMissionFilter === tab.id
                                                  ? "bg-primary text-white border-primary"
                                                  : "bg-surface hover:bg-card-bg text-muted border-border"
                                              }`}
                                              onClick={() =>
                                                setHistoryMissionFilter(tab.id)
                                              }
                                            >
                                              {tab.label}
                                            </button>
                                          ))}
                                        </div>

                                        {/* Grid of 20 challenges */}
                                        <div className="challenges-grid">
                                          {challenges
                                            .filter(
                                              (c) =>
                                                historyMissionFilter === "all" ||
                                                c.iv === historyMissionFilter,
                                            )
                                            .map((ch) => (
                                              <div
                                                key={ch.id}
                                                className={`challenge-decision-card ${
                                                  ch.status === "pending"
                                                    ? "pending"
                                                    : ch.isSafe
                                                      ? "safe"
                                                      : "unsafe"
                                                }`}
                                              >
                                                <div>
                                                  <div className="challenge-card-header">
                                                    <div className="flex items-center gap-2">
                                                      <span className="challenge-id-badge">
                                                        {ch.id}
                                                      </span>
                                                      <span className="tag text-[10px] py-0.5 px-2">
                                                        {ch.iv} · {ch.missionName}
                                                      </span>
                                                    </div>

                                                    {ch.status === "completed" ? (
                                                      ch.isSafe ? (
                                                        <span className="badge-status-tag unlocked text-[10.5px]">
                                                          <ShieldCheck size={11} />{" "}
                                                          Protective
                                                        </span>
                                                      ) : (
                                                        <span className="badge-status-tag locked text-[10.5px] bg-red/15 text-red border-red/30">
                                                          <AlertTriangle size={11} />{" "}
                                                          Unsafe
                                                        </span>
                                                      )
                                                    ) : (
                                                      <span className="text-[10.5px] text-muted italic">
                                                        Pending / Not Attempted
                                                      </span>
                                                    )}
                                                  </div>

                                                  <h4 className="challenge-title-text">
                                                    {ch.title}
                                                  </h4>

                                                  {ch.status === "completed" ? (
                                                    <div className="challenge-action-quote mt-2.5">
                                                      <span className="text-[10px] uppercase font-bold text-muted block mb-1">
                                                        Participant Chosen Decision:
                                                      </span>
                                                      <span>
                                                        &ldquo;{ch.selectedAction}&rdquo;
                                                      </span>
                                                      {!ch.isSafe &&
                                                        ch.disclosedCategory &&
                                                        ch.disclosedCategory !==
                                                          "None" && (
                                                          <span className="text-[11px] text-red font-semibold block mt-1.5">
                                                            ⚠️ Compromised Data:{" "}
                                                            {ch.disclosedCategory}
                                                          </span>
                                                        )}
                                                    </div>
                                                  ) : (
                                                    <p className="text-xs text-muted italic mt-2">
                                                      Participant has not recorded a
                                                      decision on this scenario.
                                                    </p>
                                                  )}
                                                </div>

                                                <div className="challenge-card-footer">
                                                  <span>
                                                    Risk Score:{" "}
                                                    <strong className="font-mono text-foreground">
                                                      {ch.riskScore !== null
                                                        ? `${ch.riskScore} / 4`
                                                        : "—"}
                                                    </strong>
                                                  </span>
                                                  <span>
                                                    Elapsed:{" "}
                                                    <strong className="text-foreground">
                                                      {ch.elapsedSec !== null
                                                        ? `${ch.elapsedSec}s`
                                                        : "—"}
                                                    </strong>
                                                  </span>
                                                  <span>
                                                    {colomboTime(ch.createdAt)}
                                                  </span>
                                                </div>
                                              </div>
                                            ))}
                                        </div>
                                      </div>
                                    )}

                                    {/* TAB 2: BASELINE SURVEY QUESTIONNAIRE */}
                                    {historyDetailTab === "survey" && (
                                      <div className="space-y-4">
                                        <div
                                          className="table-scroll"
                                          tabIndex={0}
                                          role="region"
                                          aria-label="Participant survey answers"
                                        >
                                          <table>
                                            <thead>
                                              <tr>
                                                <th>Question ID</th>
                                                <th>Variable / Dimension</th>
                                                <th>Answer Option Selected</th>
                                                <th>Raw Value</th>
                                                <th>Status</th>
                                              </tr>
                                            </thead>
                                            <tbody>
                                              {questions.map((q) => {
                                                const answer = s.answers[q.id];
                                                const matchedOption = q.options.find(
                                                  (o) => o.code === answer?.value,
                                                );
                                                const isAnswered =
                                                  answer?.status === "answered";

                                                return (
                                                  <tr key={q.id}>
                                                    <td>
                                                      <code className="font-bold">
                                                        {q.id}
                                                      </code>
                                                    </td>
                                                    <td>
                                                      <span className="text-xs font-medium text-foreground block">
                                                        {q.variable}
                                                      </span>
                                                      <span className="text-[11px] text-muted block max-w-md truncate">
                                                        {q.text}
                                                      </span>
                                                    </td>
                                                    <td className="text-xs">
                                                      {matchedOption ? (
                                                        <span className="font-medium text-foreground">
                                                          {matchedOption.label}
                                                        </span>
                                                      ) : (
                                                        <span className="text-muted italic">
                                                          Not answered
                                                        </span>
                                                      )}
                                                    </td>
                                                    <td className="font-mono text-xs">
                                                      {answer?.value !== null &&
                                                      answer?.value !== undefined
                                                        ? answer.value
                                                        : "—"}
                                                    </td>
                                                    <td>
                                                      <span
                                                        className={`tag text-[10px] py-0.5 px-1.5 ${
                                                          isAnswered
                                                            ? "border-emerald/30 text-emerald"
                                                            : "border-border text-muted"
                                                        }`}
                                                      >
                                                        {answer?.status || "unrecorded"}
                                                      </span>
                                                    </td>
                                                  </tr>
                                                );
                                              })}
                                            </tbody>
                                          </table>
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>



              {/* History Pagination */}
              <div className="pagination flex items-center justify-between mt-4 px-2">
                <button
                  className="button secondary small text-xs"
                  disabled={historyPage === 0}
                  onClick={() => setHistoryPage(historyPage - 1)}
                >
                  Previous
                </button>
                <span className="text-xs text-muted">
                  Page <strong>{historyPage + 1}</strong> of{" "}
                  <strong>
                    {Math.max(1, Math.ceil(historySessions.length / historyPageSize))}
                  </strong>
                  {historySessions.length > 0 && (
                    <>
                      <span className="mx-2 opacity-40">·</span>
                      Showing{" "}
                      {historyPage * historyPageSize + 1}–
                      {Math.min(
                        historySessions.length,
                        (historyPage + 1) * historyPageSize,
                      )}{" "}
                      of {historySessions.length} participants
                    </>
                  )}
                </span>
                <button
                  className="button secondary small text-xs"
                  disabled={
                    (historyPage + 1) * historyPageSize >= historySessions.length
                  }
                  onClick={() => setHistoryPage(historyPage + 1)}
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        )}

        {/* =====================================================================
            13. STATISTICAL ANALYSIS & HYPOTHESIS TESTING
            ===================================================================== */}
        {active === "statistics" && (
          <StatisticalAnalysis
            sessions={filtered}
            allSessions={realSessions}
            demo={demo}
            filters={filters}
            filterText={filterText}
          />
        )}

        {/* =====================================================================
            THREAT ANALYSIS & IMPACT COMPARISON (IV1–IV4)
            ===================================================================== */}
        {(active === "threats" || active === "iv-analysis") && (
          <div className="space-y-6">
            <div className="card border-cyan/40 bg-surface p-5">
              <div className="flex items-start gap-4 flex-wrap sm:flex-nowrap">
                <div className="icon-tile cyan shrink-0">
                  <ShieldAlert size={28} className="text-cyan" aria-hidden="true" />
                </div>
                <div className="flex-1">
                  <div className="eyebrow flex items-center gap-1.5 text-xs text-cyan font-bold tracking-wider">
                    <span className="live-pulse-dot" aria-hidden="true" />
                    <span>PRIMARY THREAT DRIVER IDENTIFIED</span>
                  </div>
                  <h2 className="text-xl font-bold mt-1">
                    Highest Simulated Privacy Risk:{" "}
                    {highestThreat
                      ? `${highestThreat.primaryIV} — ${highestThreat.threatName}`
                      : "No threat evaluation data recorded"}
                  </h2>
                  <p className="text-xs text-muted mt-1 max-w-3xl leading-relaxed">
                    {highestThreat
                      ? "University students in this study sample exhibited the highest observed simulated privacy disclosure in this category."
                      : "Awaiting participant challenge evaluation responses."}
                  </p>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4">
                    <div className="p-2.5 rounded bg-surface border">
                      <span className="text-[11px] text-muted block">PRIVACY RISK SCORE</span>
                      <strong className="text-lg font-bold font-mono text-cyan">
                        {highestThreat?.privacyRiskScore ?? 0}%
                      </strong>
                    </div>
                    <div className="p-2.5 rounded bg-surface border">
                      <span className="text-[11px] text-muted block">UNSAFE DECISION RATE</span>
                      <strong className="text-lg font-bold font-mono text-red">
                        {highestThreat?.unsafeRate ?? 0}%
                      </strong>
                    </div>
                    <div className="p-2.5 rounded bg-surface border">
                      <span className="text-[11px] text-muted block">MEAN RISK (0–4)</span>
                      <strong className="text-lg font-bold font-mono text-foreground">
                        {highestThreat?.meanPrivacyRisk ?? 0}
                      </strong>
                    </div>
                    <div className="p-2.5 rounded bg-surface border">
                      <span className="text-[11px] text-muted block">95% CONFIDENCE INTERVAL</span>
                      <strong className="text-sm font-bold font-mono text-foreground">
                        [{highestThreat?.ciLow ?? 0}, {highestThreat?.ciHigh ?? 0}]
                      </strong>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* 4 Threat Dimension Action Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {threatSummary.metrics.map((m) => {
                const targetPath =
                  m.primaryIV === "IV1"
                    ? "phishing"
                    : m.primaryIV === "IV2"
                      ? "pretexting"
                      : m.primaryIV === "IV3"
                        ? "impersonation"
                        : "links-analysis";
                return (
                  <div key={m.threatKey} className="card p-4 flex flex-col justify-between">
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <span className="tag text-xs font-mono font-bold">{m.primaryIV}</span>
                        <strong className="text-base font-mono text-cyan">{m.privacyRiskScore}% Risk</strong>
                      </div>
                      <h3 className="text-sm font-bold text-foreground mb-1">{m.threatName}</h3>
                      <p className="text-xs text-muted mb-3">
                        {m.completedAttempts} Evaluations · Unsafe: {m.unsafeRate}%
                      </p>
                    </div>
                    <TabLink
                      href={href(targetPath)}
                      onNavigate={navigateTab}
                      className="button secondary small w-full justify-center text-xs mt-2"
                    >
                      <span>Investigate {m.primaryIV}</span>
                      <ArrowRight size={13} />
                    </TabLink>
                  </div>
                );
              })}
            </div>

            {/* Horizontal Bar Chart Comparing All 4 Threats */}
            <div className="card">
              <div className="card-top">
                <h2>Threat Impact Comparison: Simulated Privacy Risk &amp; Unsafe Rate</h2>
              </div>
              {allAttempts.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-52 border border-dashed rounded-lg text-muted text-xs p-4 mt-4">
                  <ShieldAlert size={28} className="mb-2 opacity-40 text-cyan" />
                  <p className="font-semibold text-foreground text-sm">No research responses available yet</p>
                  <p className="text-[11px] text-muted mt-1">Threat impact comparison will appear once participant challenge evaluations are recorded.</p>
                </div>
              ) : (
                <div style={{ height: 320, width: "100%", marginTop: "1rem" }}>
                  <AdminBarChart
                    layout="vertical"
                    height={320}
                    data={threatSummary.metrics.map((m) => ({
                      name: m.threatName,
                      code: m.primaryIV,
                      riskScore: m.privacyRiskScore,
                      unsafeRate: m.unsafeRate,
                    }))}
                    margin={{ top: 10, right: 30, left: 140, bottom: 20 }}
                    grid={{ horizontal: false }}
                    xAxis={{ type: "number", domain: [0, 100], unit: "%", tick: { fontSize: 12 } }}
                    yAxis={{ type: "category", dataKey: "name", tick: { fontSize: 12 }, width: 130 }}
                    bars={[
                      { dataKey: "riskScore", name: "Simulated Privacy Risk Score (%)", fill: "#06b6d4", radius: [0, 4, 4, 0] },
                      { dataKey: "unsafeRate", name: "Unsafe Decision Rate (%)", fill: "#f43f5e", radius: [0, 4, 4, 0] },
                    ]}
                  />
                </div>
              )}
            </div>

            {/* Tabular Comparative Breakdown */}
            <div className="card">
              <div className="card-top">
                <h2>Threat Dimensions Comparison Table</h2>
              </div>
              <div className="table-scroll" style={{ overflowX: "auto", marginTop: "1rem" }}>
                <table style={{ width: "100%", textAlign: "left", borderCollapse: "collapse" }}>
                  <thead>
                    <tr style={{ borderBottom: "1px solid var(--border)", fontSize: "12px", color: "var(--muted)" }}>
                      <th style={{ padding: "8px" }}>Threat Variable</th>
                      <th style={{ padding: "8px" }}>Evaluations (N)</th>
                      <th style={{ padding: "8px" }}>Unsafe Decision Rate</th>
                      <th style={{ padding: "8px" }}>Privacy Risk Score</th>
                      <th style={{ padding: "8px" }}>Mean Risk (0–4)</th>
                      <th style={{ padding: "8px" }}>95% Confidence Interval</th>
                      <th style={{ padding: "8px", textAlign: "right" }}>Detailed Audit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {threatSummary.metrics.map((m) => {
                      const targetPath =
                        m.primaryIV === "IV1"
                          ? "phishing"
                          : m.primaryIV === "IV2"
                            ? "pretexting"
                            : m.primaryIV === "IV3"
                              ? "impersonation"
                              : "links-analysis";
                      return (
                        <tr key={m.threatKey} style={{ borderBottom: "1px solid var(--border)", fontSize: "13px" }}>
                          <td style={{ padding: "10px 8px", fontWeight: 600 }}>
                            <span className="tag font-mono mr-2">{m.primaryIV}</span>
                            {m.threatName}
                          </td>
                          <td style={{ padding: "10px 8px", fontFamily: "var(--font-mono, monospace)" }}>
                            {m.completedAttempts}
                          </td>
                          <td style={{ padding: "10px 8px", fontFamily: "var(--font-mono, monospace)", color: m.unsafeRate > 30 ? "var(--red, #ef4444)" : "inherit" }}>
                            {m.unsafeRate}%
                          </td>
                          <td style={{ padding: "10px 8px", fontFamily: "var(--font-mono, monospace)", fontWeight: 700, color: "var(--cyan, #06b6d4)" }}>
                            {m.privacyRiskScore}%
                          </td>
                          <td style={{ padding: "10px 8px", fontFamily: "var(--font-mono, monospace)" }}>
                            {m.meanPrivacyRisk}
                          </td>
                          <td style={{ padding: "10px 8px", fontFamily: "var(--font-mono, monospace)", fontSize: "12px" }}>
                            [{m.ciLow}, {m.ciHigh}]
                          </td>
                          <td style={{ padding: "10px 8px", textAlign: "right" }}>
                            <TabLink href={href(targetPath)} onNavigate={navigateTab} className="button secondary small text-xs">
                              Examine
                            </TabLink>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* Legacy / Bookmark Question Explorer */}
        {(active === "questions" || active === "report") && (
          <>
            <div className="question-toolbar">
              <label className="search-box">
                <Search size={18} />
                <input
                  value={search}
                  placeholder="Search question ID, wording, or dimension"
                  onChange={(e) => setSearch(e.target.value)}
                  aria-label="Search questions"
                />
              </label>
              <TabLink className="button secondary" href={href("report")} onNavigate={navigateTab}>
                <Printer size={16} /> All-question report
              </TabLink>
              {active === "report" && (
                <button
                  className="button primary"
                  onClick={() => window.print()}
                >
                  Print report
                </button>
              )}
            </div>
            {selected ? (
              <>
                <TabLink className="text-link" href={href("questions")} onNavigate={navigateTab}>
                  View all questions
                </TabLink>
                <QuestionChart
                  q={selected}
                  sessions={filtered}
                  filters={filterText}
                  onError={setError}
                />
              </>
            ) : (
              sections.map((section) => (
                <section key={section.id} className="question-group">
                  <h2>
                    {section.id}. {section.title}{" "}
                    <span className="tag">{section.role}</span>
                  </h2>
                  {shown
                    .filter((q) => q.section === section.id)
                    .map((q) =>
                      active === "report" ? (
                        <QuestionChart
                          key={q.id}
                          q={q}
                          sessions={filtered}
                          filters={filterText}
                          onError={setError}
                        />
                      ) : (
                        <TabLink
                          className="question-row"
                          href={href("questions/" + q.id)}
                          onNavigate={navigateTab}
                          key={q.id}
                        >
                          <span className="question-number">{q.id}</span>
                          <div>
                            <strong>{q.text}</strong>
                            <small>{q.dimension ?? q.variable}</small>
                          </div>
                          <span className="tag">
                            n = {aggregateQuestion(q, filtered).validN}
                          </span>
                        </TabLink>
                      ),
                    )}
                </section>
              ))
            )}
            {!shown.length && (
              <div className="state-box">
                <h2>No matching questions</h2>
                <p>Try another ID or part of the question text.</p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/* =========================================================================
   REUSABLE THREAT ANALYSIS COMPONENT (FOR IV1, IV2, IV3, IV4)
   ========================================================================= */
function ThreatAnalysisPanel({
  ivCode,
  threatName,
  missionCode,
  description,
  scenarioIds,
  attempts,
}: {
  ivCode: string;
  threatName: string;
  missionCode: string;
  description: string;
  scenarioIds: readonly string[];
  attempts: Attempt[];
}) {
  const attemptedOnly = attempts.filter(
    (a) => a.primaryIV === ivCode && a.selectedAction !== null,
  );
  const unsafeCount = attemptedOnly.filter((a) => a.unsafe === true).length;
  const unsafeRate = attemptedOnly.length
    ? Math.round((unsafeCount / attemptedOnly.length) * 100)
    : 0;
  const protectiveRate = attemptedOnly.length ? Math.max(0, 100 - unsafeRate) : 0;
  const totalRisk = attemptedOnly.reduce(
    (sum, a) => sum + (a.privacyRiskScore ?? 0),
    0,
  );
  const meanRisk = attemptedOnly.length
    ? Number((totalRisk / attemptedOnly.length).toFixed(2))
    : 0;

  // Action breakdown
  const actionCounts: Record<string, number> = {
    report: 0,
    verify: 0,
    ignore: 0,
    proceed: 0,
  };
  attemptedOnly.forEach((a) => {
    if (a.selectedAction && actionCounts[a.selectedAction] !== undefined) {
      actionCounts[a.selectedAction]++;
    }
  });

  // Disclosed information breakdown
  const infoCounts: Record<string, number> = {};
  attemptedOnly.forEach((a) => {
    const cat = a.disclosedInfoCategory || (a.unsafe ? "Disclosed Info" : "None");
    infoCounts[cat] = (infoCounts[cat] || 0) + 1;
  });

  return (
    <div className="space-y-6">
      <div className="card">
        <div className="card-top">
          <div>
            <span className="eyebrow text-cyan font-bold">{ivCode} · EMPIRICAL RESEARCH ANALYSIS</span>
            <h2 className="text-xl font-bold mt-1">{threatName}</h2>
            <p className="text-xs text-muted mt-1 max-w-3xl leading-relaxed">{description}</p>
          </div>
          <span className="tag">{missionCode}</span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4">
          <div className="card p-3 text-center">
            <span className="text-xs text-muted block">EVALUATIONS</span>
            <strong className="text-xl font-bold font-mono text-foreground">
              {attemptedOnly.length}
            </strong>
            <span className="text-[11px] text-muted block mt-0.5">Scenarios Reviewed</span>
          </div>
          <div className="card p-3 text-center">
            <span className="text-xs text-muted block">UNSAFE DECISION RATE</span>
            <strong className="text-xl font-bold font-mono text-red">
              {unsafeRate}%
            </strong>
            <span className="text-[11px] text-muted block mt-0.5">{unsafeCount} Unsafe Actions</span>
          </div>
          <div className="card p-3 text-center">
            <span className="text-xs text-muted block">MEAN PRIVACY RISK</span>
            <strong className="text-xl font-bold font-mono text-cyan">
              {meanRisk} <small className="text-xs text-muted">/ 4</small>
            </strong>
            <span className="text-[11px] text-muted block mt-0.5">Disclosure Severity</span>
          </div>
          <div className="card p-3 text-center">
            <span className="text-xs text-muted block">PROTECTIVE RATE</span>
            <strong className="text-xl font-bold font-mono text-emerald">
              {protectiveRate}%
            </strong>
            <span className="text-[11px] text-muted block mt-0.5">Safe Actions / Reported</span>
          </div>
        </div>
      </div>

      {/* Decision Actions & Disclosed Info Visualizations */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="card">
          <h3 className="text-sm font-semibold mb-3">Decision Action Distribution</h3>
          {attemptedOnly.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-52 border border-dashed rounded-lg text-muted text-xs p-4">
              <Gamepad2 size={24} className="mb-2 opacity-40 text-cyan" />
              <p className="font-semibold text-foreground text-sm">No research responses available yet</p>
              <p className="text-[11px] text-muted mt-1">Decision actions will be tracked when participants take this challenge.</p>
            </div>
          ) : (
            <div style={{ height: 220, width: "100%" }}>
              <AdminBarChart
                height={220}
                data={[
                  { action: "Report to IT", count: actionCounts.report, fill: "#10b981" },
                  { action: "Verify Channel", count: actionCounts.verify, fill: "#06b6d4" },
                  { action: "Ignore / Delete", count: actionCounts.ignore, fill: "#f59e0b" },
                  { action: "Proceed (Unsafe)", count: actionCounts.proceed, fill: "#f43f5e" },
                ]}
                margin={{ top: 10, right: 20, left: 0, bottom: 20 }}
                grid={{ vertical: false }}
                xAxis={{ dataKey: "action", tick: { fontSize: 11 } }}
                yAxis={{ tick: { fontSize: 11 } }}
                bars={[{ dataKey: "count", name: "Decisions", radius: [4, 4, 0, 0] }]}
              />
            </div>
          )}
        </div>

        <div className="card">
          <h3 className="text-sm font-semibold mb-3">Disclosed Information Categories</h3>
          {attemptedOnly.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-52 border border-dashed rounded-lg text-muted text-xs p-4">
              <ShieldCheck size={24} className="mb-2 opacity-40 text-cyan" />
              <p className="font-semibold text-foreground text-sm">No research responses available yet</p>
              <p className="text-[11px] text-muted mt-1">Disclosed information risk categories will appear once decisions are submitted.</p>
            </div>
          ) : (
            <div className="space-y-2 mt-2">
              {Object.entries(infoCounts).map(([cat, count]) => {
                const pct = attemptedOnly.length
                  ? Math.round((count / attemptedOnly.length) * 100)
                  : 0;
                const isSafe = cat === "None";
                return (
                  <div
                    key={cat}
                    className="p-2.5 rounded bg-surface border flex items-center justify-between text-xs"
                  >
                    <div>
                      <span className={`font-semibold ${isSafe ? "text-emerald" : "text-red"}`}>
                        {cat}
                      </span>
                      <span className="text-muted block text-[11px]">
                        {isSafe ? "Protected: No credentials or info disclosed" : "Simulated personal info exposure"}
                      </span>
                    </div>
                    <div className="text-right">
                      <strong className="font-mono text-sm">{count}</strong>
                      <span className="text-muted block text-[11px]">{pct}%</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Per-Scenario Detailed Breakdown Table */}
      <div className="card">
        <h3 className="text-sm font-semibold mb-2">Scenario Performance Breakdown ({threatName})</h3>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Scenario ID</th>
                <th>Scenario Title</th>
                <th>Evaluations</th>
                <th>Unsafe Count</th>
                <th>Unsafe Rate</th>
                <th>Mean Risk (0–4)</th>
                <th>Median Time</th>
              </tr>
            </thead>
            <tbody>
              {scenarioIds.map((id) => {
                const scAttempts = attempts.filter(
                  (a) => a.scenarioId === id && a.selectedAction !== null,
                );
                const unsafe = scAttempts.filter((a) => a.unsafe === true).length;
                const rate = scAttempts.length
                  ? Math.round((unsafe / scAttempts.length) * 100)
                  : 0;
                const risk = scAttempts.length
                  ? Number(
                      (
                        scAttempts.reduce(
                          (s, a) => s + (a.privacyRiskScore ?? 0),
                          0,
                        ) / scAttempts.length
                      ).toFixed(2),
                    )
                  : 0;
                const times = scAttempts
                  .map((a) => a.elapsedMs / 1000)
                  .sort((a, b) => a - b);
                const med = times.length
                  ? times[Math.floor(times.length / 2)].toFixed(1) + "s"
                  : "—";
                return (
                  <tr key={id}>
                    <th><code>{id}</code></th>
                    <td className="text-xs">{SCENARIO_TITLES[id] || id}</td>
                    <td>{scAttempts.length}</td>
                    <td>{unsafe}</td>
                    <td>
                      <span className={rate > 50 ? "text-red font-semibold" : ""}>
                        {rate}%
                      </span>
                    </td>
                    <td className="font-mono text-cyan">{risk}</td>
                    <td>{med}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Observed Empirical Summary Box */}
      <div className="card p-4 bg-surface-subtle border">
        <h4 className="text-sm font-semibold flex items-center gap-1.5 text-cyan mb-1.5">
          <ShieldAlert size={16} aria-hidden="true" />
          <span>Observed Module Summary: {threatName}</span>
        </h4>
        <p className="text-xs text-muted leading-relaxed">
          {attemptedOnly.length > 0
            ? `${unsafeRate}% unsafe decision rate (${unsafeCount} of ${attemptedOnly.length} recorded evaluations; protective rate: ${protectiveRate}%; mean privacy risk score: ${meanRisk}/4).`
            : "No participant challenge evaluations have been recorded yet for this threat module."}
        </p>
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  detail,
}: {
  label: string;
  value: number;
  detail: string;
}) {
  return (
    <div className="stat-card">
      <span>{label}</span>
      <strong>{value}</strong>
      <p>{detail}</p>
    </div>
  );
}

function QuestionChart({
  q,
  sessions,
  filters,
  onError,
}: {
  q: Question;
  sessions: Session[];
  filters: string;
  onError: (e: string) => void;
}) {
  const a = aggregateQuestion(q, sessions);
  function summary() {
    const content = toCsv([
      [
        "question_id",
        "question_text",
        "dimension",
        "code",
        "label",
        "count",
        "percentage",
        "valid_n",
        "missing_n",
        "filters",
      ],
      ...a.rows.map((r) => [
        q.id,
        q.text,
        q.dimension ?? q.variable,
        r.code,
        r.label,
        r.count,
        r.percentage,
        a.validN,
        a.missingN,
        filters,
      ]),
    ]);
    const url = URL.createObjectURL(
      new Blob([content], { type: "text/csv;charset=utf-8" }),
    );
    const el = document.createElement("a");
    el.href = url;
    el.download = q.id + "-summary.csv";
    el.click();
    URL.revokeObjectURL(url);
  }
  return (
    <article className="card chart-card">
      <div className="chart-meta">
        <span className="question-number">{q.id}</span>
        <span className="tag">
          SECTION {q.section} · {q.role}
        </span>
      </div>
      <h2>{q.text}</h2>
      <p>{q.dimension ?? q.variable}</p>
      <div className="chart-denominators">
        <span>
          <strong>{a.validN}</strong> valid responses
        </span>
        <span>
          <strong>{a.missingN}</strong> missing
        </span>
        <span>Percentages use valid n = {a.validN}</span>
      </div>
      <p className="small-copy">Filters: {filters}</p>
      {a.validN === 0 ? (
        <div className="state-box">
          <h3>No valid responses yet</h3>
          <p>
            All original categories remain available below, including zero
            counts.
          </p>
        </div>
      ) : (
        <div
          className="chart-visual"
          role="img"
          aria-label={
            q.id + " response distribution; full values in the following table."
          }
        >
          <AdminBarChart
            layout="vertical"
            minWidth={0}
            height={Math.max(260, a.rows.length * 56)}
            data={a.rows}
            margin={{ top: 8, right: 30, left: 0, bottom: 15 }}
            grid={{ horizontal: false, stroke: "#e5e8f0" }}
            xAxis={{ type: "number", domain: [0, 100], percentTick: true, tick: { fontSize: 12 } }}
            yAxis={{
              dataKey: "label",
              type: "category",
              width: 190,
              tick: { fontSize: 12, fill: "#34415b" },
              tickLine: false,
              axisLine: false,
            }}
            tooltipLabel="Valid responses"
            bars={[{ dataKey: "percentage", fill: "#786bd1", radius: [0, 4, 4, 0], barSize: 24 }]}
          />
        </div>
      )}
      <div className="table-scroll">
        <table>
          <caption className="sr-only">
            {q.id} accessible response distribution; percentages exclude missing
            answers.
          </caption>
          <thead>
            <tr>
              <th>Response category</th>
              <th>Count</th>
              <th>% of valid n = {a.validN}</th>
            </tr>
          </thead>
          <tbody>
            {a.rows.map((r) => (
              <tr key={r.code}>
                <th>
                  {q.type === "scale" ? r.code + " · " : ""}
                  {r.label}
                </th>
                <td>{r.count}</td>
                <td>{r.percentage.toFixed(1)}%</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th>Valid responses</th>
              <td>{a.validN}</td>
              <td>{a.validN ? "100.0%" : "—"}</td>
            </tr>
            <tr>
              <th>Missing (skipped / not answered)</th>
              <td>{a.missingN}</td>
              <td>Excluded</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="chart-actions">
        <button
          className="button secondary"
          onClick={() =>
            downloadChart(q, a, filters, "svg").catch(() =>
              onError("Unable to download chart. Please retry."),
            )
          }
        >
          SVG
        </button>
        <button
          className="button secondary"
          onClick={() =>
            downloadChart(q, a, filters, "png").catch(() =>
              onError("Unable to download chart. Please retry."),
            )
          }
        >
          PNG
        </button>
        <button className="button secondary" onClick={summary}>
          Summary CSV
        </button>
      </div>
    </article>
  );
}
