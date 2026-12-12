"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { apiAnalyze } from "../../../../../generated/sdk/client";
import { AnalysisResult, type AnalyzeResult } from "./AnalysisResult";
import {
  admissionUnavailableNotice,
  isQuotaCode,
  parseRetryAfter,
  quotaNotice,
  type Notice,
} from "./notice";

interface FieldIssues {
  title?: string;
  body?: string;
  request?: string;
}

function countCodePoints(s: string): number {
  return [...s].length;
}

export function AnalyzeForm() {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<AnalyzeResult | null>(null);
  const [issues, setIssues] = useState<FieldIssues>({});
  const [notice, setNotice] = useState<Notice | null>(null);

  const titleRef = useRef<HTMLTextAreaElement | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (pending) return;
    if (issues.title) titleRef.current?.focus();
    else if (issues.body) bodyRef.current?.focus();
  }, [issues, pending]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;

    setResult(null);
    setNotice(null);
    setIssues({});

    // Client-side required check mirrors server semantics; server remains authoritative.
    const hasTitle = title.trim().length > 0;
    const hasBody = body.trim().length > 0;
    if (!hasTitle && !hasBody) {
      const next: FieldIssues = {
        title: "Укажите заголовок или текст новости.",
        body: "Укажите заголовок или текст новости.",
      };
      setIssues(next);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setPending(true);
    try {
      const payload = body ? (title ? { title, body } : { body }) : { title };
      const response = await apiAnalyze(payload, { signal: controller.signal });
      if (!mountedRef.current) return;
      if (response.status === 200) {
        setResult(response.data);
      } else if (response.status === 400 && response.data?.code === "invalid_input") {
        const next: FieldIssues = {};
        for (const issue of response.data.issues) {
          next[issue.field] ??= issue.message;
        }
        setIssues(next);
      } else if (response.status === 429 && isQuotaCode(response.data?.code)) {
        // Quotas are refusals, not failures: the models were never called, so
        // the entered text stays and the next attempt is a real retry.
        setNotice(
          quotaNotice(response.data.code, parseRetryAfter(response.headers.get("Retry-After"))),
        );
      } else if (
        response.status === 503 &&
        response.data?.code === "analysis-admission-unavailable"
      ) {
        setNotice(admissionUnavailableNotice());
      } else {
        const message = response.data?.message;
        setNotice({
          tone: "error",
          message:
            typeof message === "string" && message
              ? message
              : "Не удалось выполнить разбор. Попробуйте ещё раз.",
        });
      }
    } catch {
      if (!mountedRef.current) return;
      if (!controller.signal.aborted) {
        setNotice({
          tone: "error",
          message: "Не удалось выполнить разбор. Проверьте соединение и попробуйте ещё раз.",
        });
      }
    } finally {
      if (mountedRef.current) setPending(false);
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  return (
    <>
      <form onSubmit={onSubmit} noValidate>
        <div className="field">
          <label htmlFor="title">Заголовок</label>
          <div className="hint" id="title-hint">
            До 400 знаков. Можно оставить пустым, если заполнен текст.
          </div>
          <textarea
            id="title"
            ref={titleRef}
            rows={2}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            aria-describedby={`title-hint${issues.title ? " title-error" : ""}`}
            aria-invalid={issues.title ? true : undefined}
            disabled={pending}
          />
          <div className="hint">{countCodePoints(title)} / 400</div>
          {issues.title ? (
            <div className="field-error" id="title-error" role="alert">
              {issues.title}
            </div>
          ) : null}
        </div>

        <div className="field">
          <label htmlFor="body">Текст новости</label>
          <div className="hint" id="body-hint">
            До 6 000 знаков. Можно оставить пустым, если заполнен заголовок.
          </div>
          <textarea
            id="body"
            ref={bodyRef}
            rows={8}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            aria-describedby={`body-hint${issues.body ? " body-error" : ""}`}
            aria-invalid={issues.body ? true : undefined}
            disabled={pending}
          />
          <div className="hint">{countCodePoints(body)} / 6000</div>
          {issues.body ? (
            <div className="field-error" id="body-error" role="alert">
              {issues.body}
            </div>
          ) : null}
        </div>

        {issues.request && !notice ? (
          <div className="alert" role="alert">
            {issues.request}
          </div>
        ) : null}
        {notice ? (
          <div
            className={notice.tone === "info" ? "alert alert-info" : "alert"}
            role="alert"
            data-tone={notice.tone}
          >
            <div>{notice.message}</div>
            {notice.detail ? <div className="alert-detail">{notice.detail}</div> : null}
          </div>
        ) : null}

        <button type="submit" disabled={pending}>
          {pending ? "Разбираем…" : "Разобрать"}
        </button>
      </form>

      {result ? <AnalysisResult result={result} /> : null}
    </>
  );
}
