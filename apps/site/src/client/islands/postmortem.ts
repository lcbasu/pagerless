// Blameless postmortem template generator: fill a few fields, get Markdown to paste anywhere.

export type Incident = { title: string; date: string; duration: string; impact: string; cause: string; fix: string };

export function postmortem(i: Incident): string {
  const v = (s: string, fallback: string) => s.trim() || fallback;
  return `# Postmortem: ${v(i.title, "<what broke, in plain words>")}

**Date:** ${v(i.date, "<YYYY-MM-DD>")}
**Duration:** ${v(i.duration, "<from first signal to resolved>")}
**Status:** Draft

## Summary
${v(i.title, "<What broke>")}. ${v(i.fix, "<How it was fixed>")}.

## Impact
${v(i.impact, "<Who was affected, how many, for how long, and what they couldn't do>")}

## Timeline (all times in one time zone)
| Time | What happened |
| --- | --- |
| <hh:mm> | First signal |
| <hh:mm> | A person was reached |
| <hh:mm> | Fix applied |
| <hh:mm> | Confirmed resolved |

## Cause
${v(i.cause, "<The chain of conditions that allowed this, not a person>")}

## What went well
- <Keep doing this>

## What to change
| Action | Owner | Due |
| --- | --- | --- |
| <Change that prevents this or catches it sooner> | <name> | <date> |
`;
}

function mount(): void {
  const form = document.querySelector<HTMLFormElement>("#pm-form");
  const out = document.querySelector<HTMLTextAreaElement>("#pm-out");
  if (!form || !out) return;
  const val = (id: string) => form.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${id}`)?.value ?? "";
  const render = () => {
    out.value = postmortem({
      title: val("pm-title"),
      date: val("pm-date"),
      duration: val("pm-duration"),
      impact: val("pm-impact"),
      cause: val("pm-cause"),
      fix: val("pm-fix"),
    });
  };
  form.addEventListener("input", render);
  form.addEventListener("submit", (e) => e.preventDefault());
  document.querySelector("#pm-copy")?.addEventListener("click", async (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    try {
      await navigator.clipboard.writeText(out.value);
      b.textContent = "Copied";
    } catch {
      out.select();
      b.textContent = "Selected: press Copy";
    }
  });
  render();
}

if (typeof document !== "undefined") mount();
