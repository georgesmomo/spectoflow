# Active workflow

The enabled steps below define how work flows for this project. Check = enabled; uncheck or remove a
line to change the pipeline (you can also edit this from the dashboard). This file is the single
source of truth for the workflow.

Each step is one line; what follows it in `{…}` says how it runs, and all of it is optional:
`needs:A,B` what must be done first (default: the step above) · `when:<condition>` run it only when the task
matches (size, type, touches, target, rigor, mode) — otherwise it is skipped, and announced · `required` a
`when` can never skip it · `gate:user|policy` ask first · `check:test|health|artifact` verified by code, not by
the agent's word · `on-reject:<step> max:<n>` a negative verdict goes back to that step, at most n times ·
`profile:read|build|deliver` · `id:<slug>`. `spectoflow next` runs the graph step by step.

- [x] Brainstorm {cap:intake skill:clarify when:type=new|feature&&size>=standard}
- [x] Analysis {cap:analysis skill:analyze-requirements when:size>=standard&&type!=bugfix}
- [x] Spec {cap:intake skill:write-spec when:size>=standard&&type!=bugfix||type=new}
- [x] Plan {cap:planning skill:write-plan when:size>=standard&&type!=bugfix||type=new gate:user}
- [x] Develop {cap:implementation skill:implement}
- [x] Unit tests {cap:testing skill:write-tests needs:Develop check:test required}
- [ ] Integration tests (optional) {cap:testing skill:write-e2e-tests needs:Develop}
- [ ] End-to-end tests (optional) {cap:testing skill:write-e2e-tests needs:Develop}
- [ ] Security review (optional) {cap:security skill:security-review needs:Develop when:touches=auth|payment|secrets}
- [x] Review {cap:quality skill:code-review needs:"Unit tests,Integration tests,End-to-end tests,Security review" on-reject:Develop max:3}
- [ ] Deliver (optional) {cap:operations skill:deploy when:target!=none check:health profile:deliver}
