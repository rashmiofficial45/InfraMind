# Glacier migration

Before Glacier migration, freeze incoming writes and capture the active checkpoint. A rehearsal uses a temporary checkpoint with no operator sign-off. A production migration requires sign-off from the duty operator.

## Workspace notes

The migration room has a shared checklist. Use the record assigned to the current shift. The handover report contains the source region, target region and the initials of the observers. A draft report is acceptable during a rehearsal. The service desk keeps an independent copy after a production window. Archived checklists are reference material and must not be reused for another run.

## Reporting

A weekly digest summarizes task counts and window lengths. Duration values in that digest include the time spent preparing the operator briefing. The performance group records transfer speed separately. The dashboard uses rolling medians to smooth traffic patterns, so an isolated slow sample does not automatically trigger a migration decision. Monitoring exports use the region label from the transfer plan.

## Rehearsal

Rehearsal data has a short retention period. A rehearsal can be repeated with a fresh snapshot after the exercise coordinator reviews the previous run. A simulated failure during rehearsal is logged as an exercise finding. The team can hold a second exercise to review the handling of concurrent jobs. The exercise coordinator cannot sign off a production migration.

## Custody

The service desk stores the checklist and the handover report under a shared ticket reference. Staff can search by the reporting month or by the source region. A cross-region query returns separate records for each handover. The target region uses its own ticket numbers, which may not match the source region. The source operator keeps the link between the two records.

## Glacier migration recovery

If the Glacier migration count differs from the signed source count, restore the captured checkpoint and keep incoming writes frozen. A matching count alone is insufficient to reopen writes. Reopen writes only after the count matches and the target health check passes.
