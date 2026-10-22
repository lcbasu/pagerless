import { event, init } from "pagerless/extension";

// Top level, so the worker reports from its first line and hears relayed events after a restart.
init({ key: "pl_pub_example_client_key" });

chrome.runtime.onInstalled.addListener(() => {
  event({ title: "Demo Helper installed", severity: "log" });
});
