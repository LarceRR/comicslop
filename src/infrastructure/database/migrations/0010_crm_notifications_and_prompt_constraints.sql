-- Enforce one active versioned prompt per category and produce durable UI notifications from audit events.
UPDATE prompt_templates
SET status = 'draft', updated_at = now()
WHERE status = 'active' AND active_version_id IS NULL;

WITH ranked AS (
  SELECT id,
         row_number() OVER (PARTITION BY category ORDER BY updated_at DESC, created_at DESC, id DESC) AS position
  FROM prompt_templates
  WHERE status = 'active' AND active_version_id IS NOT NULL
)
UPDATE prompt_templates p
SET status = 'draft', updated_at = now()
FROM ranked r
WHERE p.id = r.id AND r.position > 1;

CREATE UNIQUE INDEX IF NOT EXISTS prompt_templates_one_active_per_category_idx
ON prompt_templates(category)
WHERE status = 'active';

CREATE OR REPLACE FUNCTION comicslop_notify_audit_event()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  notification_type text;
  notification_title text;
  notification_link text;
  notification_description text;
BEGIN
  CASE NEW.event_type
    WHEN 'generation.completed' THEN
      notification_type := 'success';
      notification_title := 'Generation completed';
      notification_link := '/generation';
    WHEN 'generation.failed' THEN
      notification_type := 'error';
      notification_title := 'Generation failed';
      notification_link := '/generation';
    WHEN 'generation.qa_failed' THEN
      notification_type := 'warning';
      notification_title := 'Quality review needs attention';
      notification_link := '/generation';
    WHEN 'publication.published' THEN
      notification_type := 'success';
      notification_title := 'Publication successful';
      notification_link := '/publications';
    WHEN 'publication.failed' THEN
      notification_type := 'error';
      notification_title := 'Publication failed';
      notification_link := '/publications';
    WHEN 'publication.unknown' THEN
      notification_type := 'warning';
      notification_title := 'Publication outcome is unknown';
      notification_link := '/publications';
    WHEN 'publication.needs_reauth' THEN
      notification_type := 'error';
      notification_title := 'Social account needs reauthorization';
      notification_link := '/connections';
    WHEN 'publication.ambiguous_recovered' THEN
      notification_type := 'warning';
      notification_title := 'Publication needs manual verification';
      notification_link := '/publications';
    WHEN 'social.connected' THEN
      notification_type := 'success';
      notification_title := 'Social account connected';
      notification_link := '/connections';
    WHEN 'social.disconnected' THEN
      notification_type := 'warning';
      notification_title := 'Social account disconnected';
      notification_link := '/connections';
    WHEN 'social.needs_reauth' THEN
      notification_type := 'error';
      notification_title := 'Social account needs reauthorization';
      notification_link := '/connections';
    ELSE
      RETURN NEW;
  END CASE;

  notification_description := COALESCE(
    NULLIF(NEW.metadata ->> 'error', ''),
    NULLIF(NEW.metadata ->> 'provider', ''),
    NULLIF(NEW.metadata ->> 'title', ''),
    NULLIF(NEW.metadata ->> 'stage', ''),
    NEW.subject_id,
    'A Comicslop operation requires your attention.'
  );

  INSERT INTO notifications (type, title, description, link, dedupe_key)
  VALUES (
    notification_type,
    notification_title,
    left(notification_description, 500),
    notification_link,
    'audit:' || NEW.id::text
  )
  ON CONFLICT (dedupe_key) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS comicslop_audit_notification_trigger ON audit_events;
CREATE TRIGGER comicslop_audit_notification_trigger
AFTER INSERT ON audit_events
FOR EACH ROW
EXECUTE FUNCTION comicslop_notify_audit_event();
