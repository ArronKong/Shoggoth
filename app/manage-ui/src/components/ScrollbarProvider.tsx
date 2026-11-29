import { useEffect } from "react";
import { installDocumentScrollbars } from "../lib/documentScrollbars";
import "./ScrollbarProvider.css";

export { SCROLLBAR_CONFIG } from "../lib/documentScrollbars";

export default function ScrollbarProvider(): null {
  useEffect(installDocumentScrollbars, []);
  return null;
}
