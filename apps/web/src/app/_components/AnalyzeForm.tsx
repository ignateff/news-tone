"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ActionIcon, Alert, Button, Divider, Group, Modal, Text, Textarea } from "@mantine/core";
import { IconAlertTriangle, IconInfoCircle, IconTrash, IconX } from "@tabler/icons-react";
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

type FieldName = "title" | "body";

/** Server limits (`apps/api/src/http/validate.ts`), counted in Unicode code points. */
const LIMITS: Record<FieldName, number> = { title: 400, body: 6000 };

/** Prototype counters read `1 234 / 6 000`, so grouping is on even below 10 000. */
const countFormat = new Intl.NumberFormat("ru-RU", { useGrouping: "always" });

/** How many signs the text is over the limit — «на 1 знак», «на 2 знака», «на 5 знаков». */
const signUnits = new Intl.PluralRules("ru-RU");
const signs: Record<Intl.LDMLPluralRule, string> = {
  one: "знак",
  few: "знака",
  many: "знаков",
  other: "знака",
  zero: "знаков",
  two: "знака",
};

/** Prototype field paddings: 14px above and below the text of the textarea, which
 * is the `lg` step of Mantine's input padding scale rather than the `md` step it
 * pairs with a 16px font.
 *
 * `color` is not a deviation: Mantine's own error styling keeps `--input-color`,
 * so pinning the text colour keeps the typed material in the prototype's ink
 * even while the field reports an error. The placeholder is pinned the same way,
 * because the error mod also repaints it.
 */
const FIELD_STYLES = {
  input: {
    paddingBlock: "var(--mantine-spacing-lg)",
    color: "var(--mantine-color-text)",
    "--input-placeholder-color": "var(--mantine-color-placeholder)",
  },
} as const;

/**
 * Error wash of an invalid field: the prototype mixes its `--marked` token 32 %
 * into `--paper`, but `--marked` has no Mantine variable of its own, so the tint
 * is mixed from the scheme-aware `--mantine-color-error` instead. Both stop at a
 * barely-there pink, which is what the prototype's 32 % of `#ffeef0` over
 * `#ffffff` amounts to.
 */
const INVALID_FIELD_STYLES = {
  input: {
    ...FIELD_STYLES.input,
    backgroundColor:
      "color-mix(in srgb, var(--mantine-color-error) 6%, var(--mantine-color-default))",
  },
} as const;

function countCodePoints(s: string): number {
  return [...s].length;
}

function hasIssues(issues: FieldIssues): boolean {
  return Object.keys(issues).length > 0;
}

/** «Сократите заголовок на 1 знак.», with the sign agreeing with the amount. */
function limitMessage(field: FieldName, excess: number): string {
  const what = field === "title" ? "заголовок" : "текст новости";
  return `Сократите ${what} на ${countFormat.format(excess)} ${signs[signUnits.select(excess)]}.`;
}

/**
 * Counter of one field: `128 / 400`, formatted for the Russian locale. It lives
 * in the field description rather than in the label row (as in the prototype)
 * because that is the slot Mantine wires into `aria-describedby`; keeping it
 * there leaves the accessible name of the textarea exactly «Заголовок» /
 * «Текст новости». The counter turns red with the field, as in the prototype.
 */
function Counter({ length, limit, invalid }: { length: number; limit: number; invalid: boolean }) {
  return (
    <Text component="span" fz={13} c={invalid ? "red" : "dimmed"} fw={invalid ? 600 : undefined}>
      {countFormat.format(length)} / {countFormat.format(limit)}
    </Text>
  );
}

/** Hint and counter of one field, spread over the width of the field. */
function FieldDescription({
  hint,
  length,
  limit,
  invalid,
}: {
  hint: string;
  length: number;
  limit: number;
  invalid: boolean;
}) {
  return (
    <Group component="span" justify="space-between" align="center" gap="sm" wrap="nowrap" w="100%">
      <Text component="span" size="sm" c="dimmed">
        {hint}
      </Text>
      <Counter length={length} limit={limit} invalid={invalid} />
    </Group>
  );
}

/** The prototype's `#required` notice: one alert above both fields. */
const REQUIRED_MESSAGE = "Укажите заголовок или текст новости.";

/**
 * One line of field-level error: the prototype's info icon and the message.
 * Used for both the live limit message and a server `400 invalid_input` issue,
 * so both arrive in the same error style.
 */
function IssueMessage({ children }: { children: ReactNode }) {
  return (
    <Group gap={7} align="center" wrap="nowrap" component="span">
      <IconInfoCircle size={16} stroke={1.8} aria-hidden="true" />
      <span>{children}</span>
    </Group>
  );
}

/**
 * A refusal or a failure: a live region (`role="alert"` is the Alert default)
 * whose tone is readable through the icon, the light colour variant of the
 * palette and the `data-tone` attribute the tests rely on.
 */
function NoticeAlert({ notice }: { notice: Notice }) {
  const info = notice.tone === "info";
  return (
    <Alert
      mt="lg"
      color={info ? "blue" : "red"}
      variant="light"
      radius="sm"
      data-tone={notice.tone}
      icon={
        info ? (
          <IconInfoCircle size={18} stroke={1.8} aria-hidden="true" />
        ) : (
          <IconAlertTriangle size={18} stroke={1.8} aria-hidden="true" />
        )
      }
    >
      <Text size="sm" fw={550}>
        {notice.message}
      </Text>
      {notice.detail ? (
        <Text size="sm" mt={4} opacity={0.9}>
          {notice.detail}
        </Text>
      ) : null}
    </Alert>
  );
}

export function AnalyzeForm() {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<AnalyzeResult | null>(null);
  const [issues, setIssues] = useState<FieldIssues>({});
  const [notice, setNotice] = useState<Notice | null>(null);
  // Prototype `submitted`: the required notice appears after a submit attempt
  // and hides again as soon as one field carries content.
  const [requiredShown, setRequiredShown] = useState(false);

  const titleRef = useRef<HTMLTextAreaElement | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  /*
   * Focus moves only when the form asks for it — a submit attempt, a field
   * clear, a server refusal — never while the user is typing. Each request
   * carries a token so that asking twice for the same field still re-focuses it.
   */
  const [focusRequest, setFocusRequest] = useState<{ field: FieldName; token: number } | null>(
    null,
  );
  const focusTokenRef = useRef(0);
  /*
   * The confirmation is a Mantine `Modal`: its focus trap, its Escape and
   * backdrop handling and its focus return to the element that was focused when
   * it opened are the built-in behaviour, not a local re-implementation.
   */
  const [clearDialogOpen, setClearDialogOpen] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (pending) return;
    if (!focusRequest) return;
    (focusRequest.field === "title" ? titleRef.current : bodyRef.current)?.focus();
  }, [focusRequest, pending]);

  function requestFocus(field: FieldName) {
    focusTokenRef.current += 1;
    setFocusRequest({ field, token: focusTokenRef.current });
  }

  // The limits are counted, not truncated: pasted material stays byte-for-byte
  // what the user pasted, and the excess is what the message asks to shorten.
  const titleLength = countCodePoints(title);
  const bodyLength = countCodePoints(body);
  const titleExcess = Math.max(0, titleLength - LIMITS.title);
  const bodyExcess = Math.max(0, bodyLength - LIMITS.body);
  /** Both fields empty after a submit attempt, and nothing over its limit. */
  const missing = requiredShown && title.trim() === "" && body.trim() === "";
  // Client errors are derived from the value, so they disappear as soon as the
  // field is fixed or cleared; server issues are dropped on the next edit.
  function clearIssue(field: FieldName) {
    setIssues((current) => {
      if (!(field in current)) return current;
      const next: FieldIssues = { ...current };
      delete next[field];
      return next;
    });
  }

  const titleClientError = titleExcess > 0 ? limitMessage("title", titleExcess) : undefined;
  const bodyClientError = bodyExcess > 0 ? limitMessage("body", bodyExcess) : undefined;
  const titleError = titleClientError ?? issues.title;
  const bodyError = bodyClientError ?? issues.body;
  const titleInvalid = missing || titleError !== undefined;
  const bodyInvalid = missing || bodyError !== undefined;
  // `true` marks the field invalid without rendering a second copy of the one
  // required message that already sits above both fields.
  const titleErrorProp = missing ? (
    true
  ) : titleError ? (
    <IssueMessage>{titleError}</IssueMessage>
  ) : undefined;
  const bodyErrorProp = missing ? (
    true
  ) : bodyError ? (
    <IssueMessage>{bodyError}</IssueMessage>
  ) : undefined;

  // Clearing one field keeps the other field, the last result and any notice
  // exactly as they are: only the field's own validation issue is dropped.
  function clearField(field: FieldName) {
    if (field === "title") setTitle("");
    else setBody("");
    setRequiredShown(false);
    clearIssue(field);
    requestFocus(field);
  }

  // Whole-form clearing is offered only while there is something to drop and no
  // analysis is running: a pending request owns the form until it settles.
  const canClearForm =
    !pending &&
    (title !== "" ||
      body !== "" ||
      result !== null ||
      notice !== null ||
      requiredShown ||
      hasIssues(issues));

  function openClearDialog() {
    setClearDialogOpen(true);
  }

  // Escape, a backdrop click and «Отменить» all land here: nothing changes, and
  // the modal returns the focus to the button that opened it (unless that
  // button just unmounted with the content it cleared).
  function cancelClearDialog() {
    setClearDialogOpen(false);
  }

  function confirmClearDialog() {
    setTitle("");
    setBody("");
    setResult(null);
    setIssues({});
    setNotice(null);
    setRequiredShown(false);
    setClearDialogOpen(false);
    requestFocus("title");
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;

    setResult(null);
    setNotice(null);
    setIssues({});

    // The form is validated before any request: an over-limit field or two empty
    // fields only move the caret to the first offending field, so no analysis is
    // ever requested for material the server would reject the same way.
    if (titleExcess > 0 || bodyExcess > 0) {
      setRequiredShown(false);
      requestFocus(titleExcess > 0 ? "title" : "body");
      return;
    }

    const hasTitle = title.trim().length > 0;
    const hasBody = body.trim().length > 0;
    if (!hasTitle && !hasBody) {
      setRequiredShown(true);
      requestFocus("title");
      return;
    }
    setRequiredShown(false);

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
        if (next.title) requestFocus("title");
        else if (next.body) requestFocus("body");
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
        {missing ? (
          <Alert
            id="required"
            color="red"
            variant="light"
            radius="sm"
            py="sm"
            px={14}
            mb="md"
            fz="sm"
            fw={550}
            c="red"
            icon={<IconInfoCircle size={18} stroke={1.8} aria-hidden="true" />}
          >
            {REQUIRED_MESSAGE}
          </Alert>
        ) : null}

        <Textarea
          id="title"
          ref={titleRef}
          size="md"
          label="Заголовок"
          labelProps={{ fw: 620 }}
          placeholder="Вставьте заголовок"
          description={
            <FieldDescription
              hint="До 400 знаков. Можно оставить пустым, если заполнен текст."
              length={titleLength}
              limit={LIMITS.title}
              invalid={titleInvalid}
            />
          }
          rows={2}
          resize="vertical"
          styles={titleInvalid ? INVALID_FIELD_STYLES : FIELD_STYLES}
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            clearIssue("title");
          }}
          error={titleErrorProp}
          errorProps={{ id: "title-error", role: "alert" }}
          rightSection={
            showTitleClear ? (
              <ActionIcon
                variant="light"
                color="gray"
                size={32}
                aria-label="Очистить заголовок"
                title="Очистить заголовок"
                onClick={() => clearField("title")}
              >
                <IconX size={18} stroke={1.8} aria-hidden="true" />
              </ActionIcon>
            ) : null
          }
          rightSectionPointerEvents="all"
          disabled={pending}
        />

        <Textarea
          id="body"
          ref={bodyRef}
          mt="lg"
          size="md"
          label="Текст новости"
          labelProps={{ fw: 620 }}
          placeholder="Вставьте текст новости"
          description={
            <FieldDescription
              hint="До 6 000 знаков. Можно оставить пустым, если заполнен заголовок."
              length={bodyLength}
              limit={LIMITS.body}
              invalid={bodyInvalid}
            />
          }
          rows={6}
          resize="vertical"
          styles={bodyInvalid ? INVALID_FIELD_STYLES : FIELD_STYLES}
          value={body}
          onChange={(e) => {
            setBody(e.target.value);
            clearIssue("body");
          }}
          error={bodyErrorProp}
          errorProps={{ id: "body-error", role: "alert" }}
          rightSection={
            showBodyClear ? (
              <ActionIcon
                variant="light"
                color="gray"
                size={32}
                aria-label="Очистить текст новости"
                title="Очистить текст новости"
                onClick={() => clearField("body")}
              >
                <IconX size={18} stroke={1.8} aria-hidden="true" />
              </ActionIcon>
            ) : null
          }
          rightSectionPointerEvents="all"
          disabled={pending}
        />

        {issues.request && !notice ? (
          <Alert
            mt="lg"
            color="red"
            variant="light"
            radius="sm"
            data-tone="error"
            icon={<IconAlertTriangle size={18} stroke={1.8} aria-hidden="true" />}
          >
            <Text size="sm" fw={550}>
              {issues.request}
            </Text>
          </Alert>
        ) : null}
        {notice ? <NoticeAlert notice={notice} /> : null}

        <Divider mt="lg" />
        <Group justify="flex-end" align="center" gap="sm" wrap="wrap" pt="md">
          {canClearForm ? (
            <Button
              type="button"
              variant="subtle"
              color="gray"
              size="sm"
              mr="auto"
              leftSection={<IconTrash size={18} stroke={1.8} aria-hidden="true" />}
              onClick={openClearDialog}
            >
              Очистить форму
            </Button>
          ) : null}
          <Button type="submit" size="md" disabled={pending} loading={pending}>
            {pending ? "Разбираем…" : "Разобрать"}
          </Button>
        </Group>
      </form>

      <Modal
        opened={clearDialogOpen}
        onClose={cancelClearDialog}
        title="Очистить форму?"
        size={560}
        withCloseButton={false}
      >
        <Text size="sm" c="dimmed">
          Будут удалены оба поля — «Заголовок» и «Текст новости», — а также результат разбора,
          ошибки и уведомления. Действие нельзя отменить.
        </Text>
        <Group justify="flex-end" gap="sm" mt="lg">
          <Button type="button" variant="default" data-autofocus onClick={cancelClearDialog}>
            Отменить
          </Button>
          <Button type="button" color="red" onClick={confirmClearDialog}>
            Очистить
          </Button>
        </Group>
      </Modal>

      {result ? <AnalysisResult result={result} /> : null}
    </>
  );
}
