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

function hasIssues(issues: FieldIssues): boolean {
  return Object.keys(issues).length > 0;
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
  // Set right before clearing a field: the focus effect below must then put the
  // caret back into the cleared field instead of the field that still has an
  // issue (submitting an empty form flags both fields at once).
  const clearFocusRef = useRef<"title" | "body" | null>(null);
  const clearDialogRef = useRef<HTMLDialogElement | null>(null);
  const clearFormButtonRef = useRef<HTMLButtonElement | null>(null);
  const cancelClearRef = useRef<HTMLButtonElement | null>(null);
  // Read by the dialog's close handler: a confirmed clear drops everything and
  // moves the caret to the title, any cancel returns it to the opening button.
  const confirmedClearRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (pending) return;
    const cleared = clearFocusRef.current;
    if (cleared) {
      clearFocusRef.current = null;
      (cleared === "title" ? titleRef.current : bodyRef.current)?.focus();
      return;
    }
    if (issues.title) titleRef.current?.focus();
    else if (issues.body) bodyRef.current?.focus();
  }, [issues, pending]);

  // Clearing one field keeps the other field, the last result and any notice
  // exactly as they are: only the field's own validation issue is dropped.
  function clearField(field: "title" | "body") {
    clearFocusRef.current = field;
    if (field === "title") setTitle("");
    else setBody("");
    setIssues((current) => {
      const next: FieldIssues = { ...current };
      delete next[field];
      return next;
    });
  }

  // Whole-form clearing is offered only while there is something to drop and no
  // analysis is running: a pending request owns the form until it settles.
  const canClearForm =
    !pending &&
    (title !== "" || body !== "" || result !== null || notice !== null || hasIssues(issues));

  function openClearDialog() {
    const dialog = clearDialogRef.current;
    if (!dialog || dialog.open) return;
    confirmedClearRef.current = false;
    dialog.showModal();
    // The native default is already the first focusable control; asking for it
    // explicitly keeps the cancellation path the same in every browser.
    cancelClearRef.current?.focus();
  }

  function cancelClearDialog() {
    confirmedClearRef.current = false;
    clearDialogRef.current?.close();
  }

  function confirmClearDialog() {
    confirmedClearRef.current = true;
    setTitle("");
    setBody("");
    setResult(null);
    setIssues({});
    setNotice(null);
    clearDialogRef.current?.close();
  }

  // "close" covers all three exits: Escape (native "cancel"), a backdrop click
  // and the explicit buttons. Escape and backdrop clicks are cancellations with
  // nothing changed, so the caret goes back to the button that opened the dialog
  // — unless that button just unmounted with the content it cleared.
  function onClearDialogClose() {
    if (confirmedClearRef.current) {
      confirmedClearRef.current = false;
      titleRef.current?.focus();
      return;
    }
    const opener = clearFormButtonRef.current;
    if (opener?.isConnected) opener.focus();
  }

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

  // The raw value counts: a whitespace-only field is still content the user can
  // clear, exactly like it can be deleted by hand.
  const showTitleClear = !pending && title !== "";
  const showBodyClear = !pending && body !== "";

  return (
    <>
      <form onSubmit={onSubmit} noValidate>
        <div className="field">
          <label htmlFor="title">Заголовок</label>
          <div className="hint" id="title-hint">
            До 400 знаков. Можно оставить пустым, если заполнен текст.
          </div>
          <div className="field-control">
            <textarea
              id="title"
              ref={titleRef}
              rows={2}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              aria-describedby={`title-hint${issues.title ? " title-error" : ""}`}
              aria-invalid={issues.title ? true : undefined}
              disabled={pending}
              data-clearable={showTitleClear ? "true" : undefined}
            />
            {showTitleClear ? (
              <button
                type="button"
                className="field-clear"
                aria-label="Очистить заголовок"
                onClick={() => clearField("title")}
              >
                <span aria-hidden="true">×</span>
              </button>
            ) : null}
          </div>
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
          <div className="field-control">
            <textarea
              id="body"
              ref={bodyRef}
              rows={8}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              aria-describedby={`body-hint${issues.body ? " body-error" : ""}`}
              aria-invalid={issues.body ? true : undefined}
              disabled={pending}
              data-clearable={showBodyClear ? "true" : undefined}
            />
            {showBodyClear ? (
              <button
                type="button"
                className="field-clear"
                aria-label="Очистить текст новости"
                onClick={() => clearField("body")}
              >
                <span aria-hidden="true">×</span>
              </button>
            ) : null}
          </div>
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

        <div className="form-actions">
          <button type="submit" disabled={pending}>
            {pending ? "Разбираем…" : "Разобрать"}
          </button>
          {canClearForm ? (
            <button
              type="button"
              className="button-secondary"
              ref={clearFormButtonRef}
              onClick={openClearDialog}
            >
              Очистить форму
            </button>
          ) : null}
        </div>
      </form>

      <dialog
        ref={clearDialogRef}
        className="clear-dialog"
        aria-labelledby="clear-dialog-title"
        aria-describedby="clear-dialog-description"
        onClick={(event) => {
          // A click that lands on the dialog element itself is a backdrop click:
          // the content below fills it edge to edge.
          if (event.target === event.currentTarget) cancelClearDialog();
        }}
        onClose={onClearDialogClose}
      >
        <div className="clear-dialog-body">
          <h2 id="clear-dialog-title">Очистить форму?</h2>
          <p id="clear-dialog-description">
            Будут удалены оба поля — «Заголовок» и «Текст новости», — а также результат разбора,
            ошибки и уведомления. Действие нельзя отменить.
          </p>
          <div className="form-actions">
            <button
              type="button"
              className="button-secondary"
              ref={cancelClearRef}
              onClick={cancelClearDialog}
            >
              Отменить
            </button>
            <button type="button" className="button-primary" onClick={confirmClearDialog}>
              Очистить
            </button>
          </div>
        </div>
      </dialog>

      {result ? <AnalysisResult result={result} /> : null}
    </>
  );
}
