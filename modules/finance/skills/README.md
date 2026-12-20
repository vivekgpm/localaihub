# Finance skills (Technical Spec §8.7)

Not implemented in M0. Each skill will be a folder:

```
skills/parse-<bank>-<product>/
  SKILL.md          # frontmatter + instructions for the model (if used at all)
  tool.ts|rs        # deterministic implementation
  schema.json       # input and output types
  fixtures/         # synthetic inputs and expected outputs
  tests/
```

`module.json` already declares `skills/parse-statement`, `skills/categorize`,
and `skills/detect-recurring` as the first three — these get built out in
Sprint 4–5 of the build plan (M2), alongside the ingest pipeline.
