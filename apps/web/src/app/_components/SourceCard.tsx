"use client";

import { useId, useState, type Ref } from "react";
import { ActionIcon, Paper, Title } from "@mantine/core";
import { IconArticle, IconChevronDown, IconPencil } from "@tabler/icons-react";
import classes from "./SourceCard.module.css";

export interface SourceCardProps {
  /** Headline of the analysed material; empty when only the text was sent. */
  title: string;
  /** Text of the analysed material; empty when only the headline was sent. */
  body: string;
  /** Opens the editor prefilled with this material. */
  onEdit: () => void;
  /** Lets the form return the focus to the pencil once the editor closes. */
  editButtonRef?: Ref<HTMLButtonElement>;
}

/**
 * KB-018: the analysed material shrinks into the prototype's source card once
 * the analysis succeeded — a document tile, the headline, a one-line preview
 * that expands in place, and the pencil returning to the editor. The preview is
 * collapsed with CSS only, so the whole text never leaves the DOM and
 * expanding is a local, network-free operation.
 */
export function SourceCard({ title, body, onEdit, editButtonRef }: SourceCardProps) {
  // Remounting the card is the only thing that collapses it again: the state is
  // local on purpose, the prototype does not keep an expanded card either.
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  const hasBody = body !== "";

  return (
    <Paper
      component="section"
      className={classes.source}
      data-expanded={expanded}
      aria-label="Исходная новость"
    >
      <div className={classes.tile} aria-hidden="true">
        <IconArticle size={25} stroke={1.7} />
      </div>
      <div className={classes.copy}>
        {title === "" ? null : (
          <Title
            order={2}
            className={classes.title}
            /* The source headline is the one h2 the prototype sets looser than
               the shared scale (`-0.018em` against `-0.032em`). The theme
               emits its tracking as an inline style, which only the `style`
               prop can overrule. */
            style={{ letterSpacing: "-0.018em" }}
          >
            {title}
          </Title>
        )}
        {hasBody ? (
          <p id={bodyId} className={classes.body}>
            {body}
          </p>
        ) : null}
      </div>
      <div className={classes.tools}>
        <ActionIcon
          ref={editButtonRef}
          className={classes.tool}
          variant="default"
          size={36}
          aria-label="Редактировать новость"
          title="Редактировать новость"
          onClick={onEdit}
        >
          <IconPencil size={19} stroke={1.8} aria-hidden="true" />
        </ActionIcon>
        {hasBody ? (
          <ActionIcon
            className={classes.tool}
            variant="default"
            size={36}
            aria-expanded={expanded}
            aria-controls={bodyId}
            aria-label={expanded ? "Свернуть текст новости" : "Показать текст новости"}
            title="Текст новости"
            onClick={() => setExpanded((current) => !current)}
          >
            <IconChevronDown
              className={classes.chevron}
              size={20}
              stroke={1.8}
              aria-hidden="true"
            />
          </ActionIcon>
        ) : null}
      </div>
    </Paper>
  );
}
