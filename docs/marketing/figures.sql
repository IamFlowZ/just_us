-- The counts and first vote dates in figures.json. Read only. Run it on the production
-- instance with `psql -At -f figures.sql`, copy the output over the same keys in figures.json, and set `reading` to that day and instance.
begin transaction read only;
with live_bills as (select id, level from bills),
summarised_bills as (
  select distinct b.id, b.level from live_bills b
  join bill_versions v on v.bill_id = b.id and v.removed_at is null
  join summaries s on s.bill_version_id = v.id and s.is_current and s.generator in ('crs','lsa')),
live_votes as (select level, voted_on from votes where removed_at is null)
select jsonb_pretty(jsonb_build_object(
  'counts', jsonb_build_object(
    'bills', (select count(*) from live_bills),
    'federalBills', (select count(*) from live_bills where level = 'federal'),
    'indianaBills', (select count(*) from live_bills where level = 'state'),
    'federalBillsWithSummary', (select count(*) from summarised_bills where level = 'federal'),
    'indianaBillsWithSummary', (select count(*) from summarised_bills where level = 'state'),
    'rollCallVotes', (select count(*) from live_votes)),
  'dates', jsonb_build_object(
    'federalVotesFrom', (select min(voted_on) from live_votes where level = 'federal'),
    'indianaVotesFrom', (select min(voted_on) from live_votes where level = 'state'))));
commit;
