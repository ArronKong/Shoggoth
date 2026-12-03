import { createContext } from "react";

/** Keep chat popups inside the active dialog's focus scope. */
export const ChatPopupContainerContext = createContext<HTMLElement | null>(null);
