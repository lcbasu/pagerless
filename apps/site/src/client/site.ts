// Copy buttons. The page works without this file: the buttons stay hidden until it runs.
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
  b.hidden = false;
  b.addEventListener("click", async () => {
    const text = b.dataset.copy || b.parentElement?.querySelector("code")?.textContent || "";
    try {
      await navigator.clipboard.writeText(text);
      b.textContent = "Copied";
    } catch {
      b.textContent = "Select and copy";
    }
    setTimeout(() => {
      b.textContent = "Copy";
    }, 1600);
  });
}
