import { Component, type ErrorInfo, type ReactNode } from "react";
import { alreadyReported, getClient } from "../global.js";

/**
 * `pagerless/react`: an error boundary, and handlers for React 19's root error options.
 *
 *   <PagerlessErrorBoundary fallback={<p>Something went wrong.</p>}>…</PagerlessErrorBoundary>
 *   createRoot(el, { onUncaughtError: reactErrorHandler(), onCaughtError: reactErrorHandler() })
 *
 * Start the client first (init from "pagerless/browser" or "pagerless/react-native").
 */

/** The component that threw, from React's component stack ("at OrderList (…)" → "OrderList"). */
export function componentOf(componentStack: string | null | undefined): string | undefined {
  const m = /^\s*(?:at\s+)?([A-Z][\w$.]*)/m.exec(componentStack ?? "");
  return m?.[1];
}

function reportReact(error: unknown, info: ErrorInfo | undefined, origin: string): void {
  try {
    if (alreadyReported(error)) return;
    const component = componentOf(info?.componentStack);
    getClient()?.capture(error, {
      tags: { handled: "no", origin, framework: "react", ...(component ? { component } : {}) },
    });
  } catch {
    // never throw from an error handler
  }
}

/** For createRoot / hydrateRoot options (React 19): onUncaughtError, onCaughtError, onRecoverableError. */
export function reactErrorHandler<I extends ErrorInfo>(
  callback?: (error: unknown, info: I) => void,
): (error: unknown, info: I) => void {
  return (error, info) => {
    reportReact(error, info, "react-root");
    callback?.(error, info);
  };
}

export interface ErrorBoundaryProps {
  children?: ReactNode;
  /** Shown instead of the children after an error; a function gets the error and a reset. */
  fallback?: ReactNode | ((props: { error: unknown; reset: () => void }) => ReactNode);
  onError?: (error: unknown, info: ErrorInfo) => void;
}

interface ErrorBoundaryState {
  error: unknown;
  failed: boolean;
}

export class PagerlessErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { error: undefined, failed: false };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error, failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    reportReact(error, info, "error-boundary");
    this.props.onError?.(error, info);
  }

  reset = (): void => {
    this.setState({ error: undefined, failed: false });
  };

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    const f = this.props.fallback;
    if (typeof f === "function") return f({ error: this.state.error, reset: this.reset });
    return f ?? null;
  }
}
