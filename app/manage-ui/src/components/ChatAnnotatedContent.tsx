import { Tooltip } from "@base-ui/react/tooltip";
import { useContext, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  annotationReplySections,
  displayExcerptText,
  type ChatAnnotation,
} from "../lib/chatAnnotations";
import { IconExcerptMessage, IconQuote } from "../pages/chatIcons";
import { ChatPopupContainerContext } from "./ChatPopupContainerContext";
import styles from "./ChatAnnotatedContent.module.css";

function AnnotationFields({ note }: { note: ChatAnnotation }) {
  const { t } = useTranslation();
  return (
    <dl className={styles.fields}>
      <dt>{t("excerpt.source")}</dt>
      <dd>{displayExcerptText(note.text)}</dd>
      {note.comment.trim() && (
        <>
          <dt>{t("excerpt.userComment")}</dt>
          <dd>{note.comment}</dd>
        </>
      )}
    </dl>
  );
}

interface Props {
  html: string;
  sentNotes?: readonly ChatAnnotation[];
  replyNotes?: readonly ChatAnnotation[];
  streaming?: boolean;
  renderContent?(html: string, streaming: boolean): ReactNode;
}

export default function ChatAnnotatedContent({
  html,
  sentNotes,
  replyNotes,
  streaming = false,
  renderContent,
}: Props) {
  const popupContainer = useContext(ChatPopupContainerContext);
  const sections = useMemo(
    () => annotationReplySections(html, replyNotes, streaming),
    [html, replyNotes, streaming],
  );
  const contentProps = (fragment: string, live: boolean) => {
    const children = renderContent?.(fragment, live);
    return children != null ? { children } : { dangerouslySetInnerHTML: { __html: fragment } };
  };
  if (sentNotes?.length) {
    const body = contentProps(html, false);
    return (
      <>
        {(html || body.children) && <div {...body} />}
        <ol className={styles.notes} data-chat-sent-annotations>
          {sentNotes.map((note) => (
            <li key={note.number} value={note.number}>
              <AnnotationFields note={note} />
            </li>
          ))}
        </ol>
      </>
    );
  }
  return (
    <>
      {sections?.map((section, index) => {
        const body = contentProps(section.html, streaming && index === sections.length - 1);
        // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
        if (!section.notes?.length) return <div key={index} {...body} />;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: preserve baseline list key
          <Tooltip.Root key={index}>
            <Tooltip.Trigger
              delay={150}
              closeDelay={140}
              closeOnClick={false}
              render={
                <div
                  // biome-ignore lint/a11y/noNoninteractiveTabindex: preserve baseline tabindex markup
                  tabIndex={0}
                  className={styles.reply}
                  data-chat-annotation-reply={section.notes.map((note) => note.number).join(" ")}
                />
              }
            >
              {section.notes.map((note) => {
                const hasComment = Boolean(note.comment.trim());
                return (
                  <div key={note.number} className={styles.replyComment} data-chat-reply-comment>
                    {hasComment ? <IconExcerptMessage /> : <IconQuote />}
                    <span>{hasComment ? note.comment : displayExcerptText(note.text)}</span>
                  </div>
                );
              })}
              <div className={styles.answer} data-chat-annotation-answer {...body} />
            </Tooltip.Trigger>
            <Tooltip.Portal container={popupContainer ?? undefined}>
              <Tooltip.Positioner
                className={styles.positioner}
                side="top"
                align="start"
                sideOffset={7}
                collisionPadding={10}
              >
                <Tooltip.Popup className={styles.hint} data-chat-annotation-hint data-excerpt-ui>
                  {section.notes.map((note) => (
                    <AnnotationFields key={note.number} note={note} />
                  ))}
                </Tooltip.Popup>
              </Tooltip.Positioner>
            </Tooltip.Portal>
          </Tooltip.Root>
        );
      })}
    </>
  );
}
