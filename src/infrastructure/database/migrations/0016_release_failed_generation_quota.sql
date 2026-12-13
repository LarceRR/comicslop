UPDATE generation_runs
SET quota_consumed = false
WHERE status IN ('failed', 'qa_failed')
  AND quota_consumed = true;
