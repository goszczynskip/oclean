-- config.json became one section per driver (2026-12-05): each recorded revision of the flat shape
-- is rewritten into it, so a run planned on one still reads the config it was planned on. A key the
-- old body left out stays out (json_patch drops a null). A rewritten body keeps its old sha256
-- (SQLite computes none): the next sync records the file in force afresh.
UPDATE `config_revision`
SET `body` = json_patch(
  json_remove(
    `body`,
    '$.scan_roots', '$.archive_roots', '$.archive_dir', '$.keep_repos', '$.delete_repos',
    '$.archive_days', '$.worktree_days', '$.artifact_days', '$.artifact_rules',
    '$.artifact_rules_disabled', '$.merged_prs', '$.keep_apps', '$.app_days', '$.docker_days',
    '$.simulator_days', '$.cloud_idle_days', '$.downloads_installer_days', '$.downloads_idle_days'
  ),
  json_object(
    'repos', json_object(
      'roots', json(`body` -> '$.scan_roots'),
      'archive_roots', json(`body` -> '$.archive_roots'),
      'archive_dir', json(`body` -> '$.archive_dir'),
      'keep', json(`body` -> '$.keep_repos'),
      'delete', json(`body` -> '$.delete_repos'),
      'archive_days', json(`body` -> '$.archive_days'),
      'worktree_days', json(`body` -> '$.worktree_days'),
      'artifact_days', json(`body` -> '$.artifact_days'),
      'delete_remote_branches', json(`body` -> '$.merged_prs.delete_remote'),
      'artifact_rules', json(`body` -> '$.artifact_rules'),
      'artifact_rules_disabled', json(`body` -> '$.artifact_rules_disabled')
    ),
    'apps', json_object(
      'keep', json(`body` -> '$.keep_apps'),
      'unused_days', json(`body` -> '$.app_days')
    ),
    'docker', CASE WHEN `body` -> '$.docker_days' IS NULL THEN NULL
      ELSE json_object('unused_days', json(`body` -> '$.docker_days')) END,
    'xcode', CASE WHEN `body` -> '$.simulator_days' IS NULL THEN NULL
      ELSE json_object('simulator_days', json(`body` -> '$.simulator_days')) END,
    'cloud', CASE WHEN `body` -> '$.cloud_idle_days' IS NULL THEN NULL
      ELSE json_object('idle_days', json(`body` -> '$.cloud_idle_days')) END,
    'downloads', CASE
      WHEN `body` -> '$.downloads_installer_days' IS NULL
        AND `body` -> '$.downloads_idle_days' IS NULL THEN NULL
      ELSE json_object(
        'installer_days', json(`body` -> '$.downloads_installer_days'),
        'idle_days', json(`body` -> '$.downloads_idle_days')
      ) END
  )
)
WHERE json_type(`body`, '$.scan_roots') IS NOT NULL;
