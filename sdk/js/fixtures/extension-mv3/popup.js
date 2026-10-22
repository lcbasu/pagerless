import { init, isEnabled, setEnabled } from "pagerless/extension";

init({ key: "pl_pub_example_client_key" });

const box = document.getElementById("reports");
isEnabled().then((on) => {
  box.checked = on;
});
box.addEventListener("change", () => setEnabled(box.checked));
