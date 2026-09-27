# just_us

Plain-English record of what Indiana's legislators do: the bills they author or cosponsor, how they
vote, and what those things mean. Enter an address, get your five legislators, get a digest.

Status: Milestone 1 (data foundation). See `docs/plan/milestone-1.md`.

## Getting started

```sh
nvm use                 # Node 24
npm ci
cp .env.example .env    # add CONGRESS_API_KEY and OPENSTATES_API_KEY
just up                 # Postgres 17 on localhost:5433
just db-migrate
just check              # typecheck + lint + tests
just board              # what's in flight
```

## Layout

`packages/shared`, `packages/db`, `packages/ingest`, `packages/geo` today; `web`, `summarize`, and
`digest` in later milestones. Design notes live in `docs/`, verified data-source research in
`docs/research/`, and the work board in `kanban/`.

## Data

Congress.gov and GovInfo (federal), senate.gov roll-call XML, Open States (Indiana General Assembly),
and the US Census Geocoder (address to district). All public data. We store resolved districts, never
addresses.
