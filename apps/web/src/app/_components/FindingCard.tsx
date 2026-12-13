"use client";

import { Accordion, Badge, Blockquote, Button, Group, Text, Title } from "@mantine/core";
import { IconQuote } from "@tabler/icons-react";
import { useState } from "react";
import type { Finding } from "../../../../../generated/sdk/client";
import {
  expandAllLabel,
  sourceLabel,
  strengthLabel,
  techniqueIcon,
  techniqueLabel,
} from "./technique-icons";
import classes from "./FindingCard.module.css";

/**
 * The confirmed findings as one «Приёмы подачи» card — prototype
 * `.findings` block and its `article.finding` rows.
 *
 * Every row is a real disclosure: the control is a `<button>` inside a heading
 * (the theme pins `order: 3`), the panel is a `region` labelled by it, and the
 * whole list can be opened or closed at once from the header. The first row is
 * open after each analysis, because the reader came for the explanation, not
 * for a list of titles.
 *
 * Only confirmed findings get here: quotes the server could not match verbatim
 * are counted in the footnote instead, never drawn as evidence.
 */

/** Accordion values, stable across renders so a reopen keeps the same panel. */
const ITEM_PREFIX = "finding-";

function itemValue(index: number): string {
  return `${ITEM_PREFIX}${index}`;
}

/** Rows open after each analysis: the first finding, if there is one. */
function initialOpen(findings: readonly Finding[]): string[] {
  return findings.length > 0 ? [itemValue(0)] : [];
}

/** The open rows plus the findings array they belong to. */
interface OpenState {
  source: readonly Finding[];
  values: string[];
}

interface FindingCardProps {
  /** Confirmed findings in the order the server returned them. */
  findings: readonly Finding[];
  /** Findings dropped for lack of a verbatim quote. */
  rejectedCount: number;
}

/**
 * One finding: technique icon and name, the field the quote comes from, the
 * verbatim quote on the quote wash and the reason it is a technique.
 */
function FindingRow({ finding, value }: { finding: Finding; value: string }) {
  const Icon = techniqueIcon(finding.type);

  return (
    <Accordion.Item
      value={value}
      component="article"
      /* Hook kept from the pre-Mantine list: «article.finding» per technique. */
      className="finding"
      data-technique={finding.type}
    >
      <Accordion.Control
        icon={
          <span className={classes.tile} aria-hidden="true">
            <Icon size={22} stroke={1.8} />
          </span>
        }
      >
        <span className={classes.name}>{techniqueLabel(finding.type)}</span>
        <Badge className={classes.tag} variant="light" color="gray" size="sm" tt="none" fw={510}>
          {sourceLabel(finding.source)}
        </Badge>
        <Badge
          className={classes.strength}
          data-strength={finding.strength}
          variant={finding.strength === 2 ? "filled" : "light"}
          color="gray"
          size="sm"
          tt="none"
          fw={finding.strength === 2 ? 650 : 510}
        >
          {strengthLabel(finding.strength)}
        </Badge>
      </Accordion.Control>
      <Accordion.Panel>
        <Blockquote
          className={classes.quote}
          classNames={{ icon: classes.quoteIcon }}
          icon={<IconQuote size={20} stroke={1.8} aria-hidden="true" />}
        >
          <span className={classes.quoteText}>{finding.quote}</span>
        </Blockquote>
        <Text className={classes.reason}>{finding.explanation}</Text>
      </Accordion.Panel>
    </Accordion.Item>
  );
}

export function FindingCard({ findings, rejectedCount }: FindingCardProps) {
  /*
   * The open rows belong to the material that was read, so a new analysis
   * starts over with its first row open. A response always brings a fresh
   * findings array, and React's own "adjust state when props change" pattern
   * resets it while rendering — no effect, and no frame that still shows the
   * previous expansion (the material may be identical, so the content cannot
   * be used as a key).
   */
  const [state, setState] = useState<OpenState>(() => ({
    source: findings,
    values: initialOpen(findings),
  }));
  if (state.source !== findings) setState({ source: findings, values: initialOpen(findings) });

  const open = state.source === findings ? state.values : initialOpen(findings);
  const allOpen = findings.length > 0 && open.length === findings.length;

  return (
    <div className={classes.card} data-findings-card>
      <Group
        className={classes.header}
        justify="space-between"
        align="center"
        gap="sm"
        wrap="nowrap"
      >
        <div className={classes.titleRow}>
          <Title order={2}>Приёмы подачи</Title>
          <span className="count" data-findings-count>
            {findings.length}
          </span>
        </div>
        {/* A single row has nothing to expand; the prototype hides it too. */}
        {findings.length > 1 ? (
          <Button
            className={classes.expand}
            variant="transparent"
            size="compact-sm"
            fw={550}
            data-expand-all
            onClick={() =>
              setState({
                source: findings,
                values: allOpen ? [] : findings.map((_finding, index) => itemValue(index)),
              })
            }
          >
            {expandAllLabel(open.length, findings.length)}
          </Button>
        ) : null}
      </Group>

      {findings.length === 0 ? (
        <Text className="no-findings">Приёмы не выявлены</Text>
      ) : (
        <Accordion
          multiple
          value={open}
          onChange={(values) => setState({ source: findings, values })}
          classNames={{
            item: classes.item,
            control: classes.control,
            label: classes.label,
            chevron: classes.chevron,
            content: classes.content,
          }}
        >
          {findings.map((finding, index) => (
            <FindingRow finding={finding} value={itemValue(index)} key={itemValue(index)} />
          ))}
        </Accordion>
      )}

      {/* The footnote stays outside the accordion: it is not a finding. */}
      {rejectedCount > 0 ? (
        <Text className={`rejected-note ${classes.note}`} size="sm">
          Отсеяно находок без дословной цитаты: {rejectedCount}
        </Text>
      ) : null}
    </div>
  );
}
