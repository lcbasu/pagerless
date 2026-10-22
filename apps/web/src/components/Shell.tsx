import { type ReactNode, useEffect, useRef } from "react";
import { Link, Navigate, NavLink, Outlet, useLocation, useOutletContext } from "react-router";
import { ApiError } from "../api";
import { useResource } from "../context";

export function Loading({ what = "Loading" }: { what?: string }) {
  return (
    <p className="skeleton" role="status">
      {what}…
    </p>
  );
}

export function ErrorNote({ error, retry }: { error: Error; retry?: () => void }) {
  return (
    <div className="err" role="alert">
      {error instanceof ApiError ? error.message : "Something went wrong. Try again."}{" "}
      {retry && (
        <button type="button" className="link-btn" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

const NAV: Array<{ to: string; label: string }> = [
  { to: "/home", label: "Home" },
  { to: "/problems", label: "Problems" },
  { to: "/apps", label: "Apps" },
  { to: "/rules", label: "Helper rules" },
  { to: "/people", label: "People" },
  { to: "/alerts", label: "Alerts" },
  { to: "/plan", label: "Plan" },
];

export type ShellContext = { refreshBadge: () => void };

/** For pages inside the shell: refresh the "needs you" badge after a change. Safe outside the shell. */
export function useShell(): ShellContext {
  return useOutletContext<ShellContext | undefined>() ?? { refreshBadge: () => {} };
}

/** Signed-in layout: charcoal sidebar with the LCD-green current page, as in the mock. */
export function Shell() {
  const location = useLocation();
  const me = useResource((api) => api.me());
  const open = useResource((api) => api.problems("open"), location.pathname);
  const navRef = useRef<HTMLElement>(null);

  // On phones the nav scrolls sideways; keep the current page in view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run on navigation.
  useEffect(() => {
    navRef.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView?.({
      block: "nearest",
      inline: "nearest",
    });
  }, [location.pathname]);

  if (me.status === "error" && me.error instanceof ApiError && me.error.status === 401) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  const openCount = open.status === "ok" ? open.data.length : 0;

  return (
    <div className="app">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <aside className="side">
        <Link to="/home" className="logo" aria-label="Pagerless home">
          pagerless
        </Link>
        <nav aria-label="Main" ref={navRef}>
          {NAV.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              aria-label={n.to === "/problems" && openCount > 0 ? `${n.label}, ${openCount} open` : undefined}
            >
              {n.label}
              {n.to === "/problems" && openCount > 0 && (
                <i className="badge" aria-hidden="true">
                  {openCount}
                </i>
              )}
            </NavLink>
          ))}
        </nav>
        <div className="me">{me.status === "ok" ? me.data.person.name : " "}</div>
      </aside>
      <main id="main" className="main" tabIndex={-1}>
        {me.status === "error" && <ErrorNote error={me.error} retry={me.reload} />}
        <Outlet context={{ refreshBadge: open.reload } satisfies ShellContext} />
      </main>
    </div>
  );
}

export function Page({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <h1 className="h2">{title}</h1>
      {children}
    </>
  );
}
