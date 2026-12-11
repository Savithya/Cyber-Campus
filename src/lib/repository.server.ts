import "server-only";
import path from "node:path";
import os from "node:os";
import {
  createHash,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { cookies } from "next/headers";
import { isResearch, demoConfig, type StudyConfig } from "./config.server";
import { supabase } from "./supabase.server";
import { readLocal, writeLocal } from "./local-session.server";

declare global {
  // eslint-disable-next-line no-var
  var __CYBER_CAMPUS_COUNTER__: number | undefined;
  // eslint-disable-next-line no-var
  var __CYBER_CAMPUS_SUBMISSIONS__: Map<string, Session> | undefined;
}

if (!globalThis.__CYBER_CAMPUS_SUBMISSIONS__) {
  globalThis.__CYBER_CAMPUS_SUBMISSIONS__ = new Map<string, Session>();
}

function getDemoDataDir(): string {
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) {
    return path.join(os.tmpdir(), ".demo-data");
  }
  return path.join(process.cwd(), ".demo-data");
}

function getCwdDataDir(): string {
  return path.join(process.cwd(), ".demo-data");
}

async function readSubmissionsFromFile(filePath: string): Promise<Session[]> {
  try {
    const raw = await readFile(filePath, "utf-8");
    const list = JSON.parse(raw);
    if (Array.isArray(list)) return list;
  } catch {}
  return [];
}

let memoryParticipantCounter = 0;

/**
 * In-process mutex that serialises counter increments within a single Node
 * instance.  Prevents two concurrent API requests from reading the same
 * counter row before either has written back.  Cross-instance atomicity
 * is guaranteed by the Supabase RPC (INSERT … ON CONFLICT DO UPDATE).
 */
let counterMutex: Promise<void> | null = null;

async function withTimeout<T>(promise: PromiseLike<T>, ms = 1500): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Database operation timed out")), ms);
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

function shouldUseSupabaseCounter(): boolean {
  if (process.env.VITEST || process.env.NODE_ENV === "test") {
    return false;
  }
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      (process.env.SUPABASE_SERVICE_ROLE_KEY ||
        process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY),
  );
}

/**
 * Persists a demo-mode session in Supabase when configured so serverless
 * deployments (e.g. Vercel) share submissions across lambda instances.
 */
async function saveDemoSubmissionToSupabase(session: Session): Promise<void> {
  if (!shouldUseSupabaseCounter()) return;
  try {
    const client = await getCounterSupabaseClient();
    if (!client) return;
    await withTimeout(
      client.from("demo_submissions").upsert({
        id: session.id,
        code: session.code ?? null,
        status: session.status,
        mode: session.mode,
        payload: session,
        updated_at: new Date().toISOString(),
      }),
      2500,
    );
  } catch {
    // Fall back silently to local file/memory store if table is not yet migrated or unreachable.
  }
}

async function getDemoSubmissionsFromSupabase(): Promise<Session[]> {
  if (!shouldUseSupabaseCounter()) return [];
  try {
    const client = await getCounterSupabaseClient();
    if (!client) return [];
    const { data, error } = await withTimeout(
      client
        .from("demo_submissions")
        .select("payload")
        .order("updated_at", { ascending: false }),
      2500,
    );
    if (error || !Array.isArray(data)) return [];
    return data
      .map((row) => (row as { payload?: Session }).payload)
      .filter((s): s is Session => Boolean(s && typeof s === "object" && s.id));
  } catch {
    return [];
  }
}

async function removeDemoSubmissionFromSupabase(codeOrId: string): Promise<void> {
  if (!shouldUseSupabaseCounter()) return;
  try {
    const client = await getCounterSupabaseClient();
    if (!client) return;
    await withTimeout(
      client
        .from("demo_submissions")
        .delete()
        .or(`id.eq.${codeOrId},code.eq.${codeOrId}`),
      2500,
    );
  } catch {
    // Silent fallback
  }
}

async function resetDemoSubmissionsInSupabase(): Promise<void> {
  if (!shouldUseSupabaseCounter()) return;
  try {
    const client = await getCounterSupabaseClient();
    if (!client) return;
    await withTimeout(
      client.from("demo_submissions").delete().neq("id", ""),
      2500,
    );
  } catch {
    // Silent fallback
  }
}

async function getCounterSupabaseClient() {
  const { serverAdminSupabase } = await import("./supabase.server");
  const admin = serverAdminSupabase();
  if (admin) return admin;
  try {
    return await supabase();
  } catch {
    return null;
  }
}

async function resetSupabaseParticipantCounter(newVal: number): Promise<void> {
  if (!shouldUseSupabaseCounter()) return;
  try {
    const client = await getCounterSupabaseClient();
    if (!client) return;
    const { error: rpcErr } = await withTimeout(
      client.rpc("reset_participant_counter", { new_val: newVal }),
    );
    if (rpcErr) {
      await withTimeout(
        client
          .from("global_participant_counter")
          .upsert({ id: 1, counter: newVal, updated_at: new Date().toISOString() }),
      );
    }
  } catch {
    // Supabase unreachable or timed out
  }
}

async function incrementGlobalParticipantCounterInSupabase(): Promise<number | null> {
  if (!shouldUseSupabaseCounter()) return null;

  // Wait for any in-flight increment on this Node instance to finish first.
  if (counterMutex) {
    await counterMutex;
  }
  let releaseMutex: () => void;
  counterMutex = new Promise<void>((r) => { releaseMutex = r; });

  try {
    const client = await getCounterSupabaseClient();
    if (!client) return null;

    // 1. Try the atomic RPC — a single INSERT … ON CONFLICT DO UPDATE that
    //    increments and returns the new value inside one Postgres statement.
    const rpcRes = await withTimeout(client.rpc("next_participant_counter"));
    if (!rpcRes.error && typeof rpcRes.data === "number" && rpcRes.data > 0) {
      return rpcRes.data;
    }

    // 2. Fallback: read-then-write with strict timeout.
    const currentRes = await withTimeout(
      client
        .from("global_participant_counter")
        .select("counter")
        .eq("id", 1)
        .maybeSingle()
    );
    const nextVal = ((currentRes.data?.counter as number) || 0) + 1;
    const upsertRes = await withTimeout(
      client
        .from("global_participant_counter")
        .upsert({ id: 1, counter: nextVal, updated_at: new Date().toISOString() })
    );
    if (!upsertRes.error) {
      return nextVal;
    }
  } catch {
    // Supabase unreachable or timed out
  } finally {
    releaseMutex!();
    counterMutex = null;
  }
  return null;
}

/**
 * In-process mutex serialising the entire nextLocalParticipantCode function so
 * that two concurrent requests on the same Node instance never derive the same
 * code from the local file/memory fallback path.
 */
let localCodeMutex: Promise<void> | null = null;

export async function nextLocalParticipantCode(options?: {
  existingCode?: string | number | null;
  clientHintCode?: string | number | null;
  resetToStart?: boolean;
  skipGlobalCounter?: boolean;
}): Promise<string> {
  // Serialise concurrent calls within this Node instance.
  if (localCodeMutex) {
    await localCodeMutex;
  }
  let releaseMutex: () => void;
  localCodeMutex = new Promise<void>((r) => { releaseMutex = r; });
  try {
    return await _nextLocalParticipantCodeInner(options);
  } finally {
    releaseMutex!();
    localCodeMutex = null;
  }
}

async function _nextLocalParticipantCodeInner(options?: {
  existingCode?: string | number | null;
  clientHintCode?: string | number | null;
  resetToStart?: boolean;
  skipGlobalCounter?: boolean;
}): Promise<string> {
  if (options?.resetToStart) {
    memoryParticipantCounter = 1;
    globalThis.__CYBER_CAMPUS_COUNTER__ = 1;
    const counterPayload = JSON.stringify({ counter: 1 }, null, 2) + "\n";
    const emptySubmissions = "[]\n";

    if (globalThis.__CYBER_CAMPUS_SUBMISSIONS__) {
      globalThis.__CYBER_CAMPUS_SUBMISSIONS__.clear();
    }

    try {
      await mkdir(getDemoDataDir(), { recursive: true });
      await writeFile(path.join(getDemoDataDir(), "participant_counter.json"), counterPayload, "utf-8").catch(() => {});
      await writeFile(path.join(getDemoDataDir(), "submissions.json"), emptySubmissions, "utf-8").catch(() => {});
    } catch {}
    try {
      await mkdir(getCwdDataDir(), { recursive: true });
      await writeFile(path.join(getCwdDataDir(), "participant_counter.json"), counterPayload, "utf-8").catch(() => {});
      await writeFile(path.join(getCwdDataDir(), "submissions.json"), emptySubmissions, "utf-8").catch(() => {});
    } catch {}
    try {
      const jar = await cookies();
      jar.set("cc_last_code", "01", {
        httpOnly: false,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge: 365 * 86400,
      });
    } catch {}

    // Reset Supabase persistent counter whenever configured so all devices stay in sync
    await resetSupabaseParticipantCounter(1);

    return "01";
  }

  // 1. Try atomic increment from Supabase global counter whenever configured
  //    (both research and demo modes) so all devices receive unique sequential IDs.
  if (!options?.skipGlobalCounter) {
    const supabaseVal = await incrementGlobalParticipantCounterInSupabase();
    if (typeof supabaseVal === "number" && supabaseVal > 0) {
      const nextCodeStr = String(supabaseVal).padStart(2, "0");
      memoryParticipantCounter = supabaseVal;
      globalThis.__CYBER_CAMPUS_COUNTER__ = supabaseVal;

      const counterPayload = JSON.stringify({ counter: supabaseVal }, null, 2) + "\n";
      try {
        await mkdir(getDemoDataDir(), { recursive: true });
        await writeFile(path.join(getDemoDataDir(), "participant_counter.json"), counterPayload, "utf-8").catch(() => {});
      } catch {}
      try {
        await mkdir(getCwdDataDir(), { recursive: true });
        await writeFile(path.join(getCwdDataDir(), "participant_counter.json"), counterPayload, "utf-8").catch(() => {});
      } catch {}
      try {
        const jar = await cookies();
        jar.set("cc_last_code", nextCodeStr, {
          httpOnly: false,
          secure: process.env.NODE_ENV === "production",
          sameSite: "lax",
          path: "/",
          maxAge: 365 * 86400,
        });
      } catch {}

      return nextCodeStr;
    }
  }

  let highestCodeFound = 0;
  let hasRealSubmissions = false;
  const allKnownNumericCodes = new Set<number>();

  // 1. Scan cwd submissions (repository baseline)
  const cwdList = await readSubmissionsFromFile(path.join(getCwdDataDir(), "submissions.json"));
  for (const s of cwdList) {
    if (s.code && /^\d+$/.test(String(s.code).trim())) {
      const n = parseInt(String(s.code).trim(), 10);
      if (n < 100000) {
        allKnownNumericCodes.add(n);
        if (n > highestCodeFound) highestCodeFound = n;
        hasRealSubmissions = true;
      }
    }
  }

  // 3. Scan runtime demo data directory (e.g. /tmp on Vercel)
  const demoList = await readSubmissionsFromFile(path.join(getDemoDataDir(), "submissions.json"));
  for (const s of demoList) {
    if (s.code && /^\d+$/.test(String(s.code).trim())) {
      const n = parseInt(String(s.code).trim(), 10);
      if (n < 100000) {
        allKnownNumericCodes.add(n);
        if (n > highestCodeFound) highestCodeFound = n;
        hasRealSubmissions = true;
      }
    }
  }

  // 4. Scan in-memory store
  if (globalThis.__CYBER_CAMPUS_SUBMISSIONS__) {
    for (const s of globalThis.__CYBER_CAMPUS_SUBMISSIONS__.values()) {
      if (s.code && /^\d+$/.test(String(s.code).trim())) {
        const n = parseInt(String(s.code).trim(), 10);
        if (n < 100000) {
          allKnownNumericCodes.add(n);
          if (n > highestCodeFound) highestCodeFound = n;
          hasRealSubmissions = true;
        }
      }
    }
  }

  // 5. Scan counter files in demo and cwd directories
  let counterFileSpecified = false;
  let counterFileVal = 0;
  const counterPaths = [
    path.join(getDemoDataDir(), "participant_counter.json"),
    path.join(getCwdDataDir(), "participant_counter.json"),
  ];
  for (const cp of counterPaths) {
    try {
      const raw = await readFile(cp, "utf-8");
      const parsed = JSON.parse(raw);
      if (typeof parsed?.counter === "number" && parsed.counter < 100000) {
        counterFileSpecified = true;
        if (parsed.counter > counterFileVal) {
          counterFileVal = parsed.counter;
        }
      }
    } catch {}
  }

  if (counterFileSpecified) {
    if (counterFileVal > highestCodeFound) {
      highestCodeFound = counterFileVal;
    } else if (counterFileVal === 0 && !hasRealSubmissions) {
      highestCodeFound = 0;
      globalThis.__CYBER_CAMPUS_COUNTER__ = 0;
      memoryParticipantCounter = 0;
    }
  }

  // Only consider memory/client hints if we haven't explicitly reset to 0 with no submissions
  if (highestCodeFound > 0 || hasRealSubmissions || !counterFileSpecified) {
    // 6. Check global and module memory counters
    if (globalThis.__CYBER_CAMPUS_COUNTER__ && globalThis.__CYBER_CAMPUS_COUNTER__ > highestCodeFound) {
      highestCodeFound = globalThis.__CYBER_CAMPUS_COUNTER__;
    }
    if (memoryParticipantCounter > highestCodeFound) {
      highestCodeFound = memoryParticipantCounter;
    }

    // 7. Check existing code from current session
    if (options?.existingCode && /^\d+$/.test(String(options.existingCode).trim())) {
      const n = parseInt(String(options.existingCode).trim(), 10);
      if (n > highestCodeFound && n < 100000) highestCodeFound = n;
    }

    // 8. Check client hint code (from browser localStorage)
    if (options?.clientHintCode && /^\d+$/.test(String(options.clientHintCode).trim())) {
      const n = parseInt(String(options.clientHintCode).trim(), 10);
      if (n > highestCodeFound && n < 100000) highestCodeFound = n;
    }

    // 9. Check long-lived cookie cc_last_code
    try {
      const jar = await cookies();
      const lastCodeCookie = jar.get("cc_last_code")?.value;
      if (lastCodeCookie && /^\d+$/.test(lastCodeCookie.trim())) {
        const n = parseInt(lastCodeCookie.trim(), 10);
        if (n > highestCodeFound && n < 100000) highestCodeFound = n;
      }
    } catch {}
  }

  let nextVal = highestCodeFound + 1;
  while (allKnownNumericCodes.has(nextVal)) {
    nextVal++;
  }
  memoryParticipantCounter = nextVal;
  globalThis.__CYBER_CAMPUS_COUNTER__ = nextVal;

  const nextCodeStr = String(nextVal).padStart(2, "0");

  // Persist counter to files
  const counterPayload = JSON.stringify({ counter: nextVal }, null, 2) + "\n";
  try {
    await mkdir(getDemoDataDir(), { recursive: true });
    await writeFile(path.join(getDemoDataDir(), "participant_counter.json"), counterPayload, "utf-8").catch(() => {});
  } catch {}
  try {
    await mkdir(getCwdDataDir(), { recursive: true });
    await writeFile(path.join(getCwdDataDir(), "participant_counter.json"), counterPayload, "utf-8").catch(() => {});
  } catch {}

  // Update cookie cc_last_code for the browser
  try {
    const jar = await cookies();
    jar.set("cc_last_code", nextCodeStr, {
      httpOnly: false,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 365 * 86400,
    });
  } catch {}

  return nextCodeStr;
}

async function getOrCreateParticipantId(): Promise<string> {
  try {
    const jar = await cookies();
    let pid = jar.get("cc_pid")?.value;
    if (!pid || !/^PART-[a-zA-Z0-9_-]{6,64}$/.test(pid)) {
      pid = "PART-" + randomUUID().slice(0, 10).toUpperCase();
      jar.set("cc_pid", pid, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "strict",
        path: "/",
        maxAge: 365 * 86400,
      });
    }
    return pid;
  } catch {
    return "PART-" + randomUUID().slice(0, 10).toUpperCase();
  }
}

/**
 * Derives valid Likert survey answers for Q6-Q25 strictly from completed cyber mission scenario attempts.
 * Only scenarios actually attempted by the participant are mapped; unattempted items remain unchanged.
 */
export function deriveSurveyAnswersFromAttempts(
  attempts: Attempt[],
  currentAnswers: Answers,
): Answers {
  const updated: Answers = { ...currentAnswers };

  if (!attempts || attempts.length === 0) {
    return updated;
  }

  const firstAttempts = attempts.filter((a) => a.attemptNumber === 1 && a.selectedAction !== null);
  if (firstAttempts.length === 0) {
    return updated;
  }

  // Scenario to Question Map (STEP 03 - STEP 06: Q6 - Q25)
  const scenarioToQuestionMap: Record<string, string> = {
    // STEP 03: Phishing Investigation (IV1) -> Q6 - Q10
    PH01: "Q6",
    PH02: "Q7",
    PH03: "Q8",
    PH04: "Q9",
    PH05: "Q10",
    // STEP 04: Pretexting Detection (IV2) -> Q11 - Q15
    PT01: "Q11",
    PT02: "Q12",
    PT03: "Q13",
    PT04: "Q14",
    PT05: "Q15",
    // STEP 05: Impersonation Investigation (IV3) -> Q16 - Q20
    IM01: "Q16",
    IM02: "Q17",
    IM03: "Q18",
    IM04: "Q19",
    IM05: "Q20",
    // STEP 06: Scam & Malicious Link Investigation (IV4) -> Q21 - Q25
    SC01: "Q21",
    SC02: "Q22",
    SC03: "Q23",
    SC04: "Q24",
    SC05: "Q25",
  };

  for (const [scId, qid] of Object.entries(scenarioToQuestionMap)) {
    const att = firstAttempts.find((a) => a.scenarioId === scId);
    if (att && att.selectedAction !== null) {
      let code = 1; // Option 1: Identified threat accurately
      if (att.selectedAction === "proceed" || att.unsafe) {
        code = 2; // Mistaken for legitimate or complied
      } else if (att.selectedAction === "ignore") {
        code = 4; // Ignored or not sure
      } else {
        code = 1;
      }
      updated[qid] = { value: code, status: "answered" };
    }
  }

  return updated;
}

export async function saveDemoSubmission(session: Session) {
  if (session.mode === "practice") return;

  // 1. Update in-memory store
  const key = session.id || session.code;
  if (globalThis.__CYBER_CAMPUS_SUBMISSIONS__) {
    globalThis.__CYBER_CAMPUS_SUBMISSIONS__.set(key, session);
  }

  // 2. Synchronize highest counter in memory and files if session has a valid numeric code
  if (session.code && /^\d+$/.test(String(session.code).trim())) {
    const codeNum = parseInt(String(session.code).trim(), 10);
    if (codeNum > (globalThis.__CYBER_CAMPUS_COUNTER__ || 0)) {
      globalThis.__CYBER_CAMPUS_COUNTER__ = codeNum;
      memoryParticipantCounter = codeNum;
      const counterPayload = JSON.stringify({ counter: codeNum });
      try {
        await mkdir(getDemoDataDir(), { recursive: true });
        await writeFile(path.join(getDemoDataDir(), "participant_counter.json"), counterPayload, "utf-8").catch(() => {});
      } catch {}
      try {
        await mkdir(getCwdDataDir(), { recursive: true });
        await writeFile(path.join(getCwdDataDir(), "participant_counter.json"), counterPayload, "utf-8").catch(() => {});
      } catch {}
    }
  }

  // 3. Save to demo data directory
  const dataDir = getDemoDataDir();
  const subPath = path.join(dataDir, "submissions.json");
  try {
    await mkdir(dataDir, { recursive: true });
    const list = await readSubmissionsFromFile(subPath);
    const idx = list.findIndex((x) => x.id === session.id);
    if (idx >= 0) {
      list[idx] = { ...list[idx], ...session };
    } else {
      list.unshift(session);
    }
    await writeFile(subPath, JSON.stringify(list, null, 2), "utf-8");
  } catch (err) {
    console.error("Failed to save demo submission:", err);
  }

  // 3. Save to cwd data directory if different and writable
  if (getCwdDataDir() !== dataDir) {
    const cwdPath = path.join(getCwdDataDir(), "submissions.json");
    try {
      await mkdir(getCwdDataDir(), { recursive: true });
      const cwdList = await readSubmissionsFromFile(cwdPath);
      const idx = cwdList.findIndex((x) => x.id === session.id);
      if (idx >= 0) {
        cwdList[idx] = { ...cwdList[idx], ...session };
      } else {
        cwdList.unshift(session);
      }
      await writeFile(cwdPath, JSON.stringify(cwdList, null, 2), "utf-8").catch(() => {});
    } catch {}
  }

  // 4. Persist to Supabase demo_submissions when configured (shared across serverless instances)
  await saveDemoSubmissionToSupabase(session);
}

function mergeSubmissionIntoMap(map: Map<string, Session>, s: Session, overrides?: Partial<Session>) {
  const k = s.id || s.submissionId || s.code;
  const existing = map.get(k);
  if (!existing) {
    map.set(k, { ...s, ...overrides });
    return;
  }
  const isSubmitted = (status?: string) =>
    status === "submitted_complete" || status === "submitted_with_missing";
  const dominantStatus = isSubmitted(s.status)
    ? s.status
    : isSubmitted(existing.status)
      ? existing.status
      : s.status;

  const mergedAnswers = {
    ...(existing.answers || {}),
    ...(s.answers || {}),
  };

  const attemptsToUse =
    (s.attempts?.length ?? 0) >= (existing.attempts?.length ?? 0)
      ? s.attempts
      : existing.attempts;

  map.set(k, {
    ...existing,
    ...s,
    status: dominantStatus,
    submittedAt: existing.submittedAt || s.submittedAt,
    answers: mergedAnswers,
    attempts: attemptsToUse,
    ...overrides,
  });
}

function matchesSubmissionKey(s: Session, key: string): boolean {
  return s.code === key || s.id === key || s.submissionId === key;
}

async function readCounterZeroState(): Promise<boolean> {
  for (const dir of new Set([getDemoDataDir(), getCwdDataDir()])) {
    try {
      const raw = await readFile(path.join(dir, "participant_counter.json"), "utf-8");
      const parsed = JSON.parse(raw);
      if (typeof parsed?.counter === "number") {
        return parsed.counter === 0;
      }
    } catch {
      // Try next counter path
    }
  }
  return false;
}

export async function getDemoSubmissions(): Promise<Session[]> {
  const mergedMap = new Map<string, Session>();

  // 1. Repository cwd submissions, runtime demo data directory (/tmp in serverless lambdas),
  //    and shared Supabase demo_submissions store (when configured)
  const [cwdList, demoList, supabaseList] = await Promise.all([
    readSubmissionsFromFile(path.join(getCwdDataDir(), "submissions.json")),
    readSubmissionsFromFile(path.join(getDemoDataDir(), "submissions.json")),
    getDemoSubmissionsFromSupabase(),
  ]);
  const hasStoredSubmissions =
    cwdList.length > 0 || demoList.length > 0 || supabaseList.length > 0;
  const counterIsZero = await readCounterZeroState();

  // If workspace data was reset to zero and no stored submissions exist, do not resurrect stale RAM or cookie state
  if (!hasStoredSubmissions && counterIsZero) {
    if (globalThis.__CYBER_CAMPUS_SUBMISSIONS__) {
      globalThis.__CYBER_CAMPUS_SUBMISSIONS__.clear();
    }
    globalThis.__CYBER_CAMPUS_COUNTER__ = 0;
    memoryParticipantCounter = 0;
    try {
      await writeLocal(null);
    } catch {
      // Outside request context or read-only render
    }
    return [];
  }

  for (const s of cwdList) {
    mergeSubmissionIntoMap(mergedMap, s);
  }
  for (const s of demoList) {
    mergeSubmissionIntoMap(mergedMap, s);
  }
  for (const s of supabaseList) {
    mergeSubmissionIntoMap(mergedMap, s);
  }

  // 2. In-memory submissions for warm lambda processes
  if (globalThis.__CYBER_CAMPUS_SUBMISSIONS__) {
    for (const s of globalThis.__CYBER_CAMPUS_SUBMISSIONS__.values()) {
      mergeSubmissionIntoMap(mergedMap, s);
    }
  }

  // 3. Synchronize active local session from cookie if present in current request
  try {
    const local = await readLocal();
    if (local?.session && local.session.mode !== "practice") {
      mergeSubmissionIntoMap(mergedMap, local.session, { mode: "demo" });
    }
  } catch {
    // Outside request context or no cookie available
  }

  const list = Array.from(mergedMap.values());

  // 4. Ensure any submitted session with attempts has its survey answers populated
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (s.attempts && s.attempts.length > 0) {
      const hasMissingQ6 = !s.answers?.Q6 || s.answers.Q6.value === null;
      if (hasMissingQ6) {
        s.answers = deriveSurveyAnswersFromAttempts(s.attempts, s.answers || {});
      }
    }
  }

  // 5. Update in-memory map & sync file
  if (globalThis.__CYBER_CAMPUS_SUBMISSIONS__) {
    for (const s of list) {
      globalThis.__CYBER_CAMPUS_SUBMISSIONS__.set(s.id || s.code, s);
    }
  }

  const subPath = path.join(getDemoDataDir(), "submissions.json");
  try {
    await mkdir(getDemoDataDir(), { recursive: true });
    await writeFile(subPath, JSON.stringify(list, null, 2), "utf-8").catch(() => {});
  } catch {}

  // 6. Exclude practice-only runs
  return list.filter((s: Session) => s.mode !== "practice");
}

export async function removeDemoSubmission(code: string) {
  if (globalThis.__CYBER_CAMPUS_SUBMISSIONS__) {
    for (const [k, s] of globalThis.__CYBER_CAMPUS_SUBMISSIONS__.entries()) {
      if (k === code || matchesSubmissionKey(s, code)) {
        globalThis.__CYBER_CAMPUS_SUBMISSIONS__.delete(k);
      }
    }
  }

  for (const dir of new Set([getDemoDataDir(), getCwdDataDir()])) {
    const subPath = path.join(dir, "submissions.json");
    try {
      const raw = await readFile(subPath, "utf-8");
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        const filtered = list.filter((x: Session) => !matchesSubmissionKey(x, code));
        if (filtered.length !== list.length) {
          await writeFile(subPath, JSON.stringify(filtered, null, 2), "utf-8");
        }
      }
    } catch {
      // silent
    }
  }

  try {
    const local = await readLocal();
    if (local?.session && matchesSubmissionKey(local.session, code)) {
      await writeLocal(null);
    }
  } catch {
    // Outside request context or read-only render
  }

  await removeDemoSubmissionFromSupabase(code);
}

export async function resetResearchData(): Promise<{ ok: boolean; message: string }> {
  // 1. Reset in-memory stores
  if (globalThis.__CYBER_CAMPUS_SUBMISSIONS__) {
    globalThis.__CYBER_CAMPUS_SUBMISSIONS__.clear();
  }
  globalThis.__CYBER_CAMPUS_COUNTER__ = 0;
  memoryParticipantCounter = 0;

  // 2. Clear disk submissions and counter files
  const emptyList = "[]\n";
  const zeroCounter = JSON.stringify({ counter: 0 }, null, 2) + "\n";

  try {
    await mkdir(getDemoDataDir(), { recursive: true });
    await writeFile(path.join(getDemoDataDir(), "submissions.json"), emptyList, "utf-8");
    await writeFile(path.join(getDemoDataDir(), "participant_counter.json"), zeroCounter, "utf-8");
  } catch {}

  try {
    await mkdir(getCwdDataDir(), { recursive: true });
    await writeFile(path.join(getCwdDataDir(), "submissions.json"), emptyList, "utf-8");
    await writeFile(path.join(getCwdDataDir(), "participant_counter.json"), zeroCounter, "utf-8");
  } catch {}

  // 3. Clear active browser session cookie & tracking identifiers
  await clearActiveSession();
  try {
    const jar = await cookies();
    jar.delete("cc_last_code");
    jar.delete("cc_pid");
  } catch {}

  // 4. Reset remote Supabase participant counter and demo_submissions if configured
  await resetSupabaseParticipantCounter(0);
  await resetDemoSubmissionsInSupabase();

  // 5. In research mode, clear remote Supabase participant tables if configured
  if (isResearch()) {
    const { serverAdminSupabase } = await import("./supabase.server");
    const admin = serverAdminSupabase();
    if (admin) {
      try {
        await admin.from("questionnaire_answers").delete().neq("missing_status", "none");
        await admin.from("questionnaire_submissions").delete().neq("status", "none");
        await admin.from("game_attempts").delete().neq("primary_iv", "none");
        await admin.from("game_runs").delete().neq("scoring_version", "none");
        await admin.from("participant_sessions").delete().neq("mode", "none");
        await admin.from("admin_audit_events").delete().eq("event", "participant_withdrawal");
      } catch (err) {
        console.error("Supabase reset error:", err);
      }
    }
  }

  return {
    ok: true,
    message: "All participant responses have been permanently removed and Research Workspace statistics reset to zero.",
  };
}

import { blankAnswers } from "./validation";
import { INSTRUMENT_VERSION, CONSENT_VERSION } from "@/content/questionnaire";
import { SCORING_VERSION } from "@/content/missions";
import { scenarios, allScenarios, answerKeys } from "@/content/scenarios.server";
import { scoreDecision } from "./scoring";
import type { Session, Answers, Attempt } from "./types";
export const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");
let cachedConfig: { data: StudyConfig; expiresAt: number } | null = null;

export async function getConfig(): Promise<StudyConfig> {
  if (!isResearch()) return demoConfig;
  if (cachedConfig && Date.now() < cachedConfig.expiresAt) {
    return cachedConfig.data;
  }
  const db = await supabase();
  const { data, error } = await db
    .from("study_config")
    .select("public_config")
    .eq("id", 1)
    .single();
  if (error || !data)
    throw new Error(
      "Research database unavailable. Your answers have not been submitted.",
    );
  const cfg = data.public_config as StudyConfig;
  cachedConfig = { data: cfg, expiresAt: Date.now() + 5 * 60 * 1000 };
  return cfg;
}
async function rpc<T>(
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const db = await supabase();
  const { data, error } = await db.rpc(name, args);
  if (error) {
    const safe = [
      "Baseline is locked",
      "Baseline required",
      "Withdrawal unavailable",
      "Session expired",
      "Study closed",
      "Invalid answer",
      "Authentication required",
      "Too many requests",
      "Invalid action",
      "Invalid scenario",
      "Invalid token",
      "Not authorised",
    ].find((x) => error.message.includes(x));
    throw new Error(
      safe ??
        "The research database could not complete this request. Your saved draft is safe; please retry.",
    );
  }
  return data as T;
}
export async function getSession(): Promise<Session | null> {
  const local = await readLocal();
  if (local && (!isResearch() || local.session.mode === "practice")) {
    let s = local.session;
    if (s.code && /^\d+$/.test(String(s.code).trim())) {
      const num = parseInt(String(s.code).trim(), 10);
      let counterIsZero = false;
      try {
        const raw = await readFile(path.join(getDemoDataDir(), "participant_counter.json"), "utf-8");
        const parsed = JSON.parse(raw);
        if (parsed?.counter === 0) counterIsZero = true;
      } catch {}

      let allEmpty = false;
      if (counterIsZero) {
        const demoDir = getDemoDataDir();
        const cwdDir = getCwdDataDir();
        const demoList = await readSubmissionsFromFile(path.join(demoDir, "submissions.json"));
        const cwdList = demoDir === cwdDir ? demoList : await readSubmissionsFromFile(path.join(cwdDir, "submissions.json"));
        allEmpty = cwdList.length === 0 && demoList.length === 0;
      }

      if (counterIsZero && allEmpty) {
        if (s.status !== "draft") {
          await writeLocal(null);
          try {
            const jar = await cookies();
            jar.delete("cc_last_code");
            jar.delete("cc_pid");
          } catch {}
          return null;
        }
      } else {
        const normalized = String(num).padStart(2, "0");
        if (s.code !== normalized) {
          s = { ...s, code: normalized };
          await writeLocal({ ...local, session: s });
        }
      }
    }
    return s;
  }
  if (!isResearch()) return null;
  const db = await supabase();
  const {
    data: { user },
    error,
  } = await db.auth.getUser();
  if (error && error.name !== "AuthSessionMissingError")
    throw new Error(
      "Unable to verify your research session. Please retry when the service is available.",
    );
  if (!user) return null;
  return rpc<Session | null>("current_session");
}
async function isCodeAlreadyTaken(code: string, currentSessionId?: string): Promise<boolean> {
  const norm = /^\d+$/.test(code.trim())
    ? String(parseInt(code.trim(), 10)).padStart(2, "0")
    : code.trim();
  const cwdList = await readSubmissionsFromFile(path.join(getCwdDataDir(), "submissions.json"));
  const demoList = await readSubmissionsFromFile(path.join(getDemoDataDir(), "submissions.json"));
  const all = [...cwdList, ...demoList];
  if (globalThis.__CYBER_CAMPUS_SUBMISSIONS__) {
    all.push(...globalThis.__CYBER_CAMPUS_SUBMISSIONS__.values());
  }
  return all.some((s) => {
    if (currentSessionId && s.id === currentSessionId) return false;
    const sNorm =
      s.code && /^\d+$/.test(String(s.code).trim())
        ? String(parseInt(String(s.code).trim(), 10)).padStart(2, "0")
        : s.code;
    return sNorm === norm;
  });
}

async function ensureSequentialResearchCode(session: Session | null | undefined): Promise<void> {
  if (!session || !session.code || !session.code.startsWith("CC-")) return;
  const nextVal = await incrementGlobalParticipantCounterInSupabase();
  if (typeof nextVal !== "number" || nextVal <= 0) return;
  const nextCodeStr = String(nextVal).padStart(2, "0");
  try {
    const { serverAdminSupabase } = await import("./supabase.server");
    const admin = serverAdminSupabase();
    if (admin) {
      const { error } = await withTimeout(
        admin
          .from("participant_sessions")
          .update({ participant_code: nextCodeStr })
          .eq("id", session.id),
      );
      if (!error) {
        session.code = nextCodeStr;
      }
    }
  } catch {
    // Keep existing code if update fails
  }
}

export async function startSession(input: {
  consented: boolean;
  eligible: boolean;
  priorExposure: boolean;
  practice: boolean;
  token: string;
  clientLastCode?: string | number;
}) {
  const existing = await getSession();
  const pid = await getOrCreateParticipantId();
  if (input.practice || !isResearch()) {
    const now = new Date();
    const sessionId = randomUUID();
    const assignedModuleOrder = [
      "phishing",
      "pretexting",
      "impersonation",
      "links",
    ];
    let nextCode: string;
    // If the participant already has an active, unsubmitted draft session on this device,
    // preserve their assigned code UNLESS another device/session has already taken that code!
    const isTaken = existing?.code ? await isCodeAlreadyTaken(existing.code, existing.id) : false;
    if (existing && existing.status === "draft" && !input.practice && existing.code && !isTaken) {
      nextCode = existing.code;
    } else {
      nextCode = await nextLocalParticipantCode({
        existingCode: isTaken ? undefined : existing?.code,
        clientHintCode: input.clientLastCode,
        skipGlobalCounter: input.practice,
      });
    }
    if (existing && existing.mode !== "practice" && (existing.status !== "draft" || isTaken)) {
      await saveDemoSubmission(existing);
    }
    const session: Session = {
      id: sessionId,
      submissionId: sessionId,
      participantId: pid,
      code: nextCode,
      mode: input.practice ? "practice" : "demo",
      status: input.practice ? "submitted_complete" : "draft",
      createdAt: now.toISOString(),
      submittedAt: input.practice ? now.toISOString() : null,
      draftExpiresAt: new Date(+now + 7 * 86400000).toISOString(),
      withdrawDeadline: input.practice
        ? null
        : new Date(+now + 7 * 86400000).toISOString(),
      instrumentVersion: INSTRUMENT_VERSION,
      consentVersion: CONSENT_VERSION,
      priorExposure: input.priorExposure,
      assignedModuleOrder,
      answers: blankAnswers(),
      attempts: [],
    };
    await writeLocal({ session, tokenHash: hashToken(input.token) });
    if (!input.practice) {
      await saveDemoSubmission(session);
    }
    return session;
  }
  const config = await getConfig();
  if (!config.collectionOpen || config.contact === demoConfig.contact)
    throw new Error(
      "Research collection is not open. The researcher must configure contact, retention, and database settings first.",
    );
  const db = await supabase();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user || (existing && existing.status !== "draft")) {
    if (user && existing && existing.status !== "draft") {
      await db.auth.signOut().catch(() => {});
    }
    const { error } = await db.auth.signInAnonymously();
    if (error)
      throw new Error(
        "Anonymous sign-in failed. Please retry or contact the researcher.",
      );
  }
  await writeLocal(null);
  const session = await rpc<Session>("start_session", {
    p_exposed: input.priorExposure,
    p_token_hash: hashToken(input.token),
    p_consent: true,
    p_eligible: true,
  });
  if (session) {
    await ensureSequentialResearchCode(session);
    session.participantId = pid;
    session.submissionId = session.id;
  }
  return session;
}

export async function startNewParticipantSession(input?: {
  token?: string;
  clientLastCode?: string | number;
  resetToStart?: boolean;
}): Promise<Session> {
  const existing = await getSession();
  const pid = "PART-" + randomUUID().slice(0, 10).toUpperCase();
  const token =
    input?.token && /^[a-f0-9]{64}$/.test(input.token)
      ? input.token
      : randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");

  if (isResearch()) {
    const config = await getConfig();
    if (!config.collectionOpen || config.contact === demoConfig.contact) {
      throw new Error(
        "Research collection is not open. The researcher must configure contact, retention, and database settings first.",
      );
    }
    if (input?.resetToStart) {
      await resetSupabaseParticipantCounter(0);
    }
    const db = await supabase();
    await db.auth.signOut().catch(() => {});
    const { error } = await db.auth.signInAnonymously();
    if (error) {
      throw new Error(
        "Anonymous sign-in failed. Please retry or contact the researcher.",
      );
    }
    await writeLocal(null);
    const session = await rpc<Session>("start_session", {
      p_exposed: false,
      p_token_hash: hashToken(token),
      p_consent: true,
      p_eligible: true,
    });
    if (session) {
      await ensureSequentialResearchCode(session);
      session.participantId = pid;
      session.submissionId = session.id;
    }
    return session;
  }

  if (existing && existing.mode !== "practice") {
    await saveDemoSubmission(existing);
  }

  const now = new Date();
  const sessionId = randomUUID();
  const assignedModuleOrder = [
    "phishing",
    "pretexting",
    "impersonation",
    "links",
  ];

  // Starting a new participant always assigns the next sequential Anonymous ID
  // (or resets to 01 when resetToStart is true).
  const isTaken = existing?.code ? await isCodeAlreadyTaken(existing.code, existing.id) : false;
  const nextCode = await nextLocalParticipantCode({
    existingCode: input?.resetToStart ? undefined : (isTaken ? undefined : existing?.code),
    clientHintCode: input?.resetToStart ? undefined : input?.clientLastCode,
    resetToStart: input?.resetToStart,
  });
  const session: Session = {
    id: sessionId,
    submissionId: sessionId,
    participantId: pid,
    code: nextCode,
    mode: "demo",
    status: "draft",
    createdAt: now.toISOString(),
    submittedAt: null,
    draftExpiresAt: new Date(+now + 7 * 86400000).toISOString(),
    withdrawDeadline: new Date(+now + 7 * 86400000).toISOString(),
    instrumentVersion: INSTRUMENT_VERSION,
    consentVersion: CONSENT_VERSION,
    priorExposure: false,
    assignedModuleOrder,
    answers: blankAnswers(),
    attempts: [],
  };
  await writeLocal({ session, tokenHash: hashToken(token) });
  await saveDemoSubmission(session);
  return session;
}
export async function saveDraft(answers: Answers) {
  const s = await getSession();
  if (!s) throw new Error("Session not found. Please begin with consent.");
  if (s.status !== "draft") return s;
  if (isResearch() && s.mode === "research")
    return rpc<Session>("save_draft", { p_answers: answers });
  const local = (await readLocal())!;
  local.session.answers = {
    ...local.session.answers,
    ...answers,
  };
  await writeLocal(local);
  if (local.session.mode !== "practice") {
    await saveDemoSubmission(local.session);
  }
  return local.session;
}
export async function submitBaseline(answers: Answers, idempotencyKey: string) {
  const s = await getSession();
  if (!s) throw new Error("Session not found.");
  if (s.mode === "practice")
    throw new Error("Practice sessions cannot submit research answers.");
  if (isResearch()) {
    if (s.status !== "draft") {
      return s;
    }
    const submitted = await rpc<Session>("submit_baseline", {
      p_answers: answers,
      p_key: idempotencyKey,
    });
    if (submitted) {
      submitted.participantId = s.participantId ?? (await getOrCreateParticipantId());
      submitted.submissionId = submitted.id;
    }
    return submitted;
  }
  const local = (await readLocal())!;
  const mergedAnswers: Answers = {
    ...local.session.answers,
    ...answers,
  };
  if (local.session.attempts && local.session.attempts.length > 0) {
    local.session.answers = deriveSurveyAnswersFromAttempts(
      local.session.attempts,
      mergedAnswers,
    );
  } else {
    local.session.answers = mergedAnswers;
  }

  const anySkipped = Object.values(local.session.answers).some(
    (a) => a.status === "skipped",
  );
  const isProfileComplete = ["Q1", "Q2", "Q3", "Q4"].every(
    (qid) => local.session.answers[qid]?.status === "answered" && local.session.answers[qid]?.value !== null,
  );
  local.session.status = (isProfileComplete && !anySkipped)
    ? "submitted_complete"
    : "submitted_with_missing";
  local.session.submittedAt = local.session.submittedAt || new Date().toISOString();
  local.session.submissionId = local.session.id;
  if (!local.session.participantId) {
    local.session.participantId = await getOrCreateParticipantId();
  }
  local.submitKey = idempotencyKey;
  await writeLocal(local);
  await saveDemoSubmission(local.session);
  return local.session;
}

export async function recordSessionToWorkspace(overrideAnswers?: Answers): Promise<{
  ok: boolean;
  session: Session;
  message: string;
}> {
  const s = await getSession();
  if (!s) {
    throw new Error("No active participant session found to record.");
  }
  if (s.mode === "practice") {
    throw new Error("Practice mode sessions are simulated and not recorded into the Research Workspace.");
  }

  // In research mode, participant data is already persisted to Supabase via
  // submit_baseline and record_attempt RPCs. Sync any derived survey answers
  // (Q6–Q25 from game attempts) back to Supabase if the session is still a draft,
  // then return the live session so the completion page reflects the real state.
  if (isResearch() && s.mode === "research") {
    let updatedAnswers = {
      ...(s.answers || {}),
      ...(overrideAnswers || {}),
    };
    if (s.attempts && s.attempts.length > 0) {
      updatedAnswers = deriveSurveyAnswersFromAttempts(s.attempts, updatedAnswers);
    }

    // Persist derived answers back to Supabase when the session is still in draft
    if (s.status === "draft") {
      try {
        const idempotencyKey = randomUUID();
        await rpc<Session>("submit_baseline", {
          p_answers: updatedAnswers,
          p_key: idempotencyKey,
        });
      } catch {
        try {
          await rpc<Session>("save_draft", { p_answers: updatedAnswers });
        } catch {
          // save_draft may reject if the session is already submitted — that is fine.
        }
      }
    }

    // Re-fetch the authoritative session state from Supabase
    const liveSession = (await rpc<Session | null>("current_session")) ?? s;

    return {
      ok: true,
      session: liveSession,
      message: `Participant answers (Anonymous ID: ${liveSession.code}) successfully recorded into the Research Workspace.`,
    };
  }

  // Demo / local mode: derive answers from attempts and persist to local storage.
  let updatedAnswers = {
    ...(s.answers || {}),
    ...(overrideAnswers || {}),
  };
  if (s.attempts && s.attempts.length > 0) {
    updatedAnswers = deriveSurveyAnswersFromAttempts(s.attempts, updatedAnswers);
  }

  const anySkipped = Object.values(updatedAnswers).some(
    (a) => a.status === "skipped",
  );
  const isProfileComplete = ["Q1", "Q2", "Q3", "Q4"].every(
    (qid) => updatedAnswers[qid]?.status === "answered" && updatedAnswers[qid]?.value !== null,
  );

  const updatedSession: Session = {
    ...s,
    answers: updatedAnswers,
    status: (isProfileComplete && !anySkipped) ? "submitted_complete" : "submitted_with_missing",
    submittedAt: s.submittedAt || new Date().toISOString(),
    submissionId: s.submissionId || s.id,
  };

  if (!updatedSession.participantId) {
    updatedSession.participantId = await getOrCreateParticipantId();
  }

  const local = await readLocal();
  if (local) {
    local.session = updatedSession;
    await writeLocal(local);
  }

  await saveDemoSubmission(updatedSession);

  return {
    ok: true,
    session: updatedSession,
    message: `Participant answers (Anonymous ID: ${updatedSession.code}) successfully recorded into the Research Workspace.`,
  };
}
export async function recordAttempt(input: {
  scenarioId: string;
  action: string | null;
  elapsedMs: number;
  idempotencyKey: string;
}) {
  const s = await getSession();
  if (!s || s.status === "draft")
    throw new Error(
      "Research profile required. Complete and submit your student profile before recording challenge attempts, or choose practice mode.",
    );
  const scenario =
    scenarios.find((x) => x.id === input.scenarioId) ??
    allScenarios.find((x) => x.id === input.scenarioId);
  if (
    !scenario ||
    (input.action !== null &&
      !scenario.choices.some((c) => c.id === input.action))
  )
    throw new Error("Invalid scenario or action.");
  const key = answerKeys[scenario.id];
  if (s.mode === "research") {
    const result = await rpc<{ session: Session; attempt: Attempt }>(
      "record_attempt",
      {
        p_scenario: input.scenarioId,
        p_action: input.action,
        p_elapsed: input.elapsedMs,
        p_key: input.idempotencyKey,
      },
    );
    return { ...result, feedback: key };
  }
  const local = (await readLocal())!;
  const previous = s.attempts.find(
    (a) => a.idempotencyKey === input.idempotencyKey,
  );
  if (previous)
    return {
      session: s,
      attempt: previous,
      feedback: answerKeys[previous.scenarioId],
    };
  const number =
    s.attempts.filter((a) => a.scenarioId === scenario.id).length + 1;
  const result = scoreDecision(input.action, key.action, number === 1, scenario.choices);
  const attempt: Attempt = {
    id: randomUUID(),
    runId: s.id,
    scenarioId: scenario.id,
    scenarioVersion: scenario.version,
    scoringVersion: SCORING_VERSION,
    primaryIV: scenario.primaryIV,
    attemptNumber: number,
    selectedAction: input.action,
    ...result,
    elapsedMs: input.elapsedMs,
    presentedOrder: scenarios.findIndex((x) => x.id === scenario.id) + 1,
    createdAt: new Date().toISOString(),
    practice: s.mode === "practice" || number > 1,
    idempotencyKey: input.idempotencyKey,
  };
  local.session.attempts.push(attempt);

  // Automatically update research variables Q6-Q25 from scenario choices
  local.session.answers = deriveSurveyAnswersFromAttempts(
    local.session.attempts,
    local.session.answers || {},
  );

  // When all 20 scenarios are finished, ensure status is submitted_complete
  const firstCompleted = local.session.attempts.filter(
    (a) => a.attemptNumber === 1 && a.selectedAction !== null,
  ).length;
  if (firstCompleted >= 20 && local.session.status !== "submitted_complete") {
    local.session.status = "submitted_complete";
    local.session.submittedAt = local.session.submittedAt || new Date().toISOString();
  }

  await writeLocal(local);
  await saveDemoSubmission(local.session);
  return { session: local.session, attempt, feedback: key };
}
export async function clearActiveSession() {
  if (isResearch()) {
    try {
      const db = await supabase();
      await db.auth.signOut();
    } catch {
      /* ignore */
    }
  }
  await writeLocal(null);
  try {
    const jar = await cookies();
    jar.delete("cc_last_code");
  } catch {}
}

export async function discardDraft() {
  const s = await getSession();
  if (s && s.status !== "draft" && s.mode !== "practice") {
    // Session is already completed/submitted. Do not delete saved research submission,
    // but safely clear the active local browser session cookie.
    await clearActiveSession();
    return;
  }
  if (s?.mode === "research") await rpc("discard_draft");
  if (s?.code) {
    await removeDemoSubmission(s.code);
  }
  await clearActiveSession();
}
export async function withdraw(code: string, token: string) {
  if (isResearch()) {
    const db = await supabase();
    const {
      data: { user },
    } = await db.auth.getUser();
    if (!user) {
      const { error } = await db.auth.signInAnonymously();
      if (error)
        throw new Error(
          "Unable to start a private deletion session. Please retry.",
        );
    }
    await rpc("withdraw_response", { p_code: code, p_token: token });
    return;
  }
  const local = await readLocal();
  if (
    !local ||
    local.session.code !== code ||
    !local.session.withdrawDeadline ||
    Date.parse(local.session.withdrawDeadline) < Date.now() ||
    !timingSafeEqual(
      Buffer.from(local.tokenHash),
      Buffer.from(hashToken(token)),
    )
  )
    throw new Error(
      "Withdrawal unavailable. Check the code, private token, deadline, and original demo browser.",
    );
  await removeDemoSubmission(code);
  await writeLocal(null);
}
