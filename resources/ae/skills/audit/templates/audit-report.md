# <Repo or topic> audit

## Audit metadata
- Repo:
- Commit audited:
- Date:
- Depth: <areas read in depth, areas reviewed lightly>

## Executive summary
<!-- At most 10 sentences. Overall health grade A to F with the reason. The top 3 risks. The top 3 opportunities. -->

## Repo map
- Purpose and users:
- Maturity:
- Stack:
- Architecture sketch:
- Conventions in use:
- Surprises:

| Directory | What it holds |
|---|---|
| | |

## Audit report
<!-- Group by dimension. Within a dimension, order by severity. Put Critical and High findings first and do not hide them in a table. Say "healthy" in one sentence for a clean dimension. -->

### Urgent
<!-- Critical and High findings across all dimensions, in prose, each with file:line. -->

### Findings
| ID | Dimension | Severity | Fact or judgment | Finding | Where | Why it matters |
|---|---|---|---|---|---|---|
| A-001 | | | | | `file:line` | |

### Hotspots
<!-- Files that are both complex and often changed, with churn numbers. -->

### Strengths
-

### Not verified
-

## Improvement strategy
### Themes
<!-- 3 to 5 themes. For each: the findings it explains, the target state, the principle. -->

### Trade-offs
<!-- What is not worth fixing now, and why. -->

### Definition of done
-

### Migration patterns
<!-- Only for structural change in running code: strangler fig, branch by abstraction or expand-contract, and why. -->

## Task plan
### Quick wins
<!-- High impact, size S. -->

### Milestone 0, safety net
<!-- For each change whose prerequisites are unclear, one note. Do not run the change. -->
- Prerequisite note:
  - Change to try:
  - Expected failure:
  - Prerequisite that would prevent it:

### Milestone 1, critical fixes
### Milestone 2, high-leverage improvements
### Milestone 3, quality and polish

| ID | Title | Milestone | Areas | Acceptance criteria | Effort | Risk | Depends on |
|---|---|---|---|---|---|---|---|
| T-001 | | | | | | | |

### Task descriptions
<!-- One paragraph per task in the table above: what the change is and why it matters. -->
- T-001 (title):

### Sketches for the top 3 tasks
<!-- Approach, key steps, gotchas. -->

## Open questions
-
