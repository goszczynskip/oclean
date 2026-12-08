-- Ignoring became keeping (2026-12-05): an owner is kept by its driver's own `keep` list, and the
-- global `ignore` goes. Each recorded revision that has one is rewritten: `ignore.apps` and
-- `appFootprint/<bundle id>` owners into apps.keep, `ignore.repos` and `repos/<path>` owners into
-- repos.keep, `docker/<key>` owners into docker.keep (an entry already there is not listed twice);
-- an owner of a driver that keeps nothing is dropped. The sha256 is written again on open
-- (store/config.ts canonicalRevisions). An ignored owner is no longer measured apart: its column goes.
UPDATE `config_revision`
SET `body` = json_set(`body`, '$.docker.keep', json((
  SELECT json_group_array(`value`) FROM (
    SELECT `value` FROM json_each(`body`, '$.docker.keep')
    UNION
    SELECT substr(`value`, 8) FROM json_each(`body`, '$.ignore.owners') WHERE `value` LIKE 'docker/%'
  )
)))
WHERE EXISTS (
  SELECT 1 FROM json_each(`body`, '$.ignore.owners') WHERE `value` LIKE 'docker/%'
);
--> statement-breakpoint
UPDATE `config_revision`
SET `body` = json_remove(
  json_set(
    `body`,
    '$.apps.keep', json((
      SELECT json_group_array(`value`) FROM (
        SELECT `value` FROM json_each(`body`, '$.apps.keep')
        UNION
        SELECT `value` FROM json_each(`body`, '$.ignore.apps')
        UNION
        SELECT substr(`value`, 14) FROM json_each(`body`, '$.ignore.owners')
        WHERE `value` LIKE 'appFootprint/%'
      )
    )),
    '$.repos.keep', json((
      SELECT json_group_array(`value`) FROM (
        SELECT `value` FROM json_each(`body`, '$.repos.keep')
        UNION
        SELECT `value` FROM json_each(`body`, '$.ignore.repos')
        UNION
        SELECT substr(`value`, 7) FROM json_each(`body`, '$.ignore.owners')
        WHERE `value` LIKE 'repos/%'
      )
    ))
  ),
  '$.ignore'
)
WHERE json_type(`body`, '$.ignore') IS NOT NULL;
--> statement-breakpoint
ALTER TABLE `measure_owner` DROP COLUMN `ignored`;
