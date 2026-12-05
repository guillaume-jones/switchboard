-- One row while Bash calls wait for sessions.search-bash, keyed by the current minute so it runs at most once a minute.
SELECT strftime('%Y-%m-%dT%H:%M', 'now') AS minute, count(*) AS pending
FROM sessions.search_commands WHERE parsed_at IS NULL
HAVING count(*) > 0
