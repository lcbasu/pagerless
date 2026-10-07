## Summary

<!-- What changes and why. Link the issue, tracker task or ladder step. -->

## Risk

<!-- Low / Medium / High, and what could break: data, billing, auth, tenant
isolation, vendor spend, prod infra. Name any migration, flag or config
change and its default. -->

## Test evidence

<!-- The tests you added or ran and their result: package or test names,
`make test` output, screenshots for UI changes. -->

## Rollback plan

<!-- How to undo this in prod: revert and redeploy, flag off, down
migration, Terraform revert. Say so if a rollback loses data or cannot be
done. -->

## Security impact

- [ ] This PR changes authentication, authorization, tenant isolation,
      secrets, encryption, outbound fetches, file uploads, audit logging,
      data deletion or production infrastructure. If checked, describe the
      impact and how it was reviewed:

<!-- Security impact details. -->

- [ ] This PR adds or bumps a dependency (npm package, Go module, Swift package,
      Gradle dependency, Terraform provider or module). If it remediates an advisory, name it
      and its severity (SLA: critical 7 days, high 30, medium 90, low next
      quarterly review).
