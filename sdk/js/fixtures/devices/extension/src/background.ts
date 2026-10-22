import { saveNote } from "./notes";

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  saveNote(msg.text).then(reply);
  return true;
});
