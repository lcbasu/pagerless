import { type FormEvent, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { Lcd } from "../components/Lcd";
import { ErrorNote } from "../components/Shell";
import { useDeps } from "../context";
import { PasskeyCancelled } from "../lib/passkey";
import { TopBar } from "./Landing";

/** "Send me a sign-in link": the same email flow on sign-up and log-in. */
function EmailLinkForm({ next }: { next?: string }) {
  const { api } = useDeps();
  const [email, setEmail] = useState("");
  const [state, setState] = useState<{ s: "idle" | "sending" | "sent" } | { s: "error"; error: Error }>({
    s: "idle",
  });

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setState({ s: "sending" });
    try {
      await api.sendEmailLink(email.trim(), next);
      setState({ s: "sent" });
    } catch (error) {
      setState({ s: "error", error: error instanceof Error ? error : new Error(String(error)) });
    }
  }

  if (state.s === "sent")
    return (
      <p className="ok-msg" role="status">
        Check your email. We sent a sign-in link to <b>{email.trim()}</b>.
      </p>
    );
  return (
    <form onSubmit={onSubmit} noValidate={false}>
      <label className="label" htmlFor="email">
        Your email
      </label>
      <input
        id="email"
        className="field"
        type="email"
        autoComplete="email"
        required
        placeholder="maya@mayasshop.com"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />
      <button type="submit" className="btn wide" disabled={state.s === "sending"}>
        {state.s === "sending" ? "Sending…" : "Send me a sign-in link"}
      </button>
      {state.s === "error" && <ErrorNote error={state.error} />}
    </form>
  );
}

export function Signup() {
  const { api, redirect } = useDeps();
  return (
    <>
      <title>Create your account · Pagerless</title>
      <TopBar minimal />
      <main id="main" className="center">
        <div className="win auth">
          <h1 className="h2">Create your account</h1>
          <button type="button" className="btn alt wide" onClick={() => redirect(api.oauthStartUrl("google"))}>
            Continue with Google
          </button>
          <button type="button" className="btn alt wide" onClick={() => redirect(api.oauthStartUrl("github"))}>
            Continue with GitHub
          </button>
          <div className="or">or</div>
          <EmailLinkForm />
          <p className="note">We'll ask you to save a passkey after this.</p>
          <p className="note">
            Already have an account? <Link to="/login">Log in</Link>
          </p>
        </div>
      </main>
    </>
  );
}

export function Login() {
  const { api, passkey, redirect } = useDeps();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? "/home";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [byEmail, setByEmail] = useState(false);

  async function logIn() {
    setBusy(true);
    setError(null);
    try {
      const options = await api.passkeyLoginOptions();
      const response = await passkey.login(options);
      const r = await api.passkeyLoginVerify(response);
      if (!r.ok) throw new Error("We couldn't log you in with that passkey.");
      navigate(from, { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <title>Log in · Pagerless</title>
      <TopBar minimal />
      <main id="main" className="center">
        <div className="win auth">
          <h1 className="sr-only">Log in</h1>
          <Lcd size="sm" lines={["WELCOME BACK"]} />
          <button type="button" className="btn wide" style={{ marginTop: 16 }} onClick={logIn} disabled={busy}>
            {busy ? "Waiting for Face ID…" : "Log in with Face ID"}
          </button>
          {error &&
            (error instanceof PasskeyCancelled ? (
              <p className="err" role="alert">
                Face ID was cancelled. Try again, or use Google or an email link.
              </p>
            ) : (
              <ErrorNote error={error} />
            ))}
          <button type="button" className="btn alt wide" onClick={() => redirect(api.oauthStartUrl("google"))}>
            Continue with Google
          </button>
          {byEmail ? (
            <EmailLinkForm next={from} />
          ) : (
            <button type="button" className="btn alt wide" onClick={() => setByEmail(true)}>
              Email me a sign-in link
            </button>
          )}
          <p className="note">No passkey on this device? Use Google or an email link. No passwords to forget.</p>
          <p className="note">
            New here? <Link to="/signup">Create an account</Link>
          </p>
        </div>
      </main>
    </>
  );
}

const LINK_TOKEN = /^[A-Za-z0-9_-]{20,100}$/;

/**
 * Where emailed sign-in links land (bugs #10, #16). Opening the page never uses the link (mail
 * scanners prefetch links); "Continue" POSTs the token, then goes where the api says.
 */
export function AuthVerify() {
  const { api } = useDeps();
  const navigate = useNavigate();
  const location = useLocation();
  const token = new URLSearchParams(location.search).get("token") ?? "";
  const valid = LINK_TOKEN.test(token);
  const [state, setState] = useState<{ s: "idle" | "busy" } | { s: "error"; error: Error }>({ s: "idle" });

  async function go() {
    setState({ s: "busy" });
    try {
      const { next } = await api.verifyEmailLink(token);
      navigate(next, { replace: true });
    } catch (error) {
      setState({ s: "error", error: error instanceof Error ? error : new Error(String(error)) });
    }
  }

  return (
    <>
      <title>Sign in · Pagerless</title>
      <TopBar minimal />
      <main id="main" className="center">
        <div className="win auth">
          <h1 className="sr-only">Sign in to Pagerless</h1>
          <Lcd size="sm" lines={["SIGN IN"]} />
          {valid && state.s !== "error" ? (
            <button
              type="button"
              className="btn wide"
              style={{ marginTop: 16 }}
              onClick={go}
              disabled={state.s === "busy"}
            >
              {state.s === "busy" ? "Signing you in…" : "Continue"}
            </button>
          ) : (
            <>
              <div style={{ marginTop: 16 }}>
                {state.s === "error" ? (
                  <ErrorNote error={state.error} />
                ) : (
                  <p className="err" role="alert">
                    This sign-in link is not valid.
                  </p>
                )}
              </div>
              <p className="note">
                <Link to="/login">Get a new link</Link>
              </p>
            </>
          )}
        </div>
      </main>
    </>
  );
}
