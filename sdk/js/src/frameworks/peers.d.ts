/**
 * React ships no types of its own; this is the little the error boundary uses, for this package's
 * typecheck only. In an app, its @types/react is used instead.
 */
declare module "react" {
  export type ReactNode = unknown;
  export interface ErrorInfo {
    componentStack?: string | null;
  }
  export class Component<P = object, S = object> {
    constructor(props: P);
    props: Readonly<P>;
    state: Readonly<S>;
    setState(state: Partial<S> | null): void;
    render(): ReactNode;
  }
}
