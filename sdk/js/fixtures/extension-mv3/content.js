// Bundle this file (content scripts cannot be ES modules); the background and popup can import directly.
import { capture, init } from "pagerless/extension";

// Only this extension's own errors are reported; events go to the background, never the page URL.
init({ key: "pl_pub_example_client_key" });

try {
  document.querySelector("main")?.setAttribute("data-demo-helper", "on");
} catch (err) {
  capture(err);
}
