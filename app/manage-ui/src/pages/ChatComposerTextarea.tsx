import { forwardRef, useCallback, type ComponentPropsWithoutRef } from "react";
import { useScrollFade } from "../lib/useScrollFade";
import "./ChatComposerScroll.css";

const ChatComposerTextarea = forwardRef<HTMLTextAreaElement, ComponentPropsWithoutRef<"textarea">>(
  function ChatComposerTextarea(
    { className = "chat-composer__input", value, onScroll, ...props },
    ref,
  ) {
    const {
      ref: observeScroll,
      onScroll: updateFade,
      ...fade
    } = useScrollFade<HTMLTextAreaElement>(true, value, false);
    const attachTextarea = useCallback(
      (node: HTMLTextAreaElement | null) => {
        observeScroll(node);
        if (typeof ref === "function") ref(node);
        else if (ref) ref.current = node;
      },
      [observeScroll, ref],
    );

    return (
      <textarea
        {...props}
        {...fade}
        ref={attachTextarea}
        className={`${className} chat-composer-scroll-field`}
        value={value}
        onScroll={(event) => {
          updateFade();
          onScroll?.(event);
        }}
      />
    );
  },
);

export default ChatComposerTextarea;
