# Evidence and Source Authority

Approved requirements establish expected outcomes. Accepted architecture decisions establish intended design. Repository implementation evidences current implementation. Tests and operational records evidence observed behaviour. Tickets and discussions may contain proposals or historical context. Documentation may be stale.

When sources conflict:
1. Identify the exact conflict and affected claim.
2. Compare source role, status, owner and freshness.
3. Do not silently choose a source when authority is unclear.
4. Report the discrepancy and its effect.
5. Request a decision only when it changes the recommended action.

Attach direct links or repository paths to material claims. Label observations, inferences, assumptions and unknowns.

## Claims about code

- Open the file before you cite it. Cite `file:line` and copy the exact code. Do not cite from memory or from a search result alone.
- Names, comments and documentation do not prove what code does. Read the implementation. When it disagrees with them, report both.
- Cite only paths, functions and settings that you found in the repository.
- Call something a pattern only when you can cite it in at least two places.
- "Not found" is a claim too. Give the searches you ran and the folders they covered. Before you report it, try another spelling and check that the search can find something you know is there.
- Reading code does not prove runtime behaviour. Label it inferred when it depends on configuration, data or timing that you did not see.
