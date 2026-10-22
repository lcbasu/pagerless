import { Link, Route, Routes } from "react-router";
import { Shell } from "./components/Shell";
import { Login, Signup } from "./pages/Auth";
import { Alerts, Apps, Home, People, Plan, Problems, Weekly } from "./pages/Dashboard";
import { Landing } from "./pages/Landing";
import { ProblemPage } from "./pages/Problem";
import { Rules } from "./pages/Rules";
import { SetupConnect, SetupHelper, SetupPeople } from "./pages/Setup";

/** Every route, used by the router and by the smoke test. */
export const ROUTES = [
  "/",
  "/signup",
  "/login",
  "/setup",
  "/setup/people",
  "/setup/helper",
  "/home",
  "/problems",
  "/problems/prb_payments",
  "/apps",
  "/rules",
  "/people",
  "/alerts",
  "/plan",
  "/weekly",
] as const;

function NotFound() {
  return (
    <main id="main" className="center">
      <title>Not found · Pagerless</title>
      <div className="win auth">
        <h1 className="h2">We can't find that page</h1>
        <p className="muted">
          <Link to="/home">Go to your dashboard</Link>
        </p>
      </div>
    </main>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/signup" element={<Signup />} />
      <Route path="/login" element={<Login />} />
      <Route path="/setup" element={<SetupConnect />} />
      <Route path="/setup/people" element={<SetupPeople />} />
      <Route path="/setup/helper" element={<SetupHelper />} />
      <Route element={<Shell />}>
        <Route path="/home" element={<Home />} />
        <Route path="/problems" element={<Problems />} />
        <Route path="/problems/:id" element={<ProblemPage />} />
        <Route path="/apps" element={<Apps />} />
        <Route path="/rules" element={<Rules />} />
        <Route path="/people" element={<People />} />
        <Route path="/alerts" element={<Alerts />} />
        <Route path="/plan" element={<Plan />} />
        <Route path="/weekly" element={<Weekly />} />
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
