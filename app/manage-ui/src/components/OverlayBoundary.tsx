import { Component, type ErrorInfo, type ReactNode } from "react";

interface OverlayBoundaryProps {
  name: string;
  children: ReactNode;
}

interface OverlayBoundaryState {
  failed: boolean;
}

// Background overlays must never take down the navigation rail or active workspace.
export default class OverlayBoundary extends Component<OverlayBoundaryProps, OverlayBoundaryState> {
  state: OverlayBoundaryState = { failed: false };

  static getDerivedStateFromError(): OverlayBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    try {
      console.error(`[OverlayBoundary:${this.props.name}]`, error, info.componentStack);
    } catch {
      /* diagnostics must never throw */
    }
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}
