# Finance agents (Technical Spec §8.6, §11)

Not implemented in M0. `module.json` declares `agents/spending-analyst` and
`agents/monthly-reviewer`. These are built starting Sprint 5 (Spending
Analyst, M2/M3) and Sprint 7 (Monthly Reviewer, M4) of the build plan.

Example shape (from the spec, §8.6):

```yaml
# agents/spending-analyst/agent.yaml
id: spending-analyst
mission: Answer questions about the user's spending using verified data.
skills: [categorize, detect-recurring, query-transactions]
tools_allowed: [sql_read, compute, render_chart]
memory: true
model_class: reason
max_steps: 8
max_cost_inr: 15
requires_approval: [send_to_provider]
outputs: [answer, citations]
```
