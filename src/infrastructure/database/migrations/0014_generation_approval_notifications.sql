CREATE OR REPLACE FUNCTION notify_comic_approval_needed()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  comic_title text;
BEGIN
  IF NEW.event_type <> 'generation.awaiting_approval' THEN
    RETURN NEW;
  END IF;

  SELECT c.title INTO comic_title
  FROM generation_runs g
  LEFT JOIN content_items c ON c.generation_run_id = g.id
  WHERE g.id::text = NEW.subject_id
  LIMIT 1;

  INSERT INTO notifications (
    type, severity, title, description, subject_type, subject_id, link, dedupe_key
  )
  VALUES (
    'generation.awaiting_approval',
    'info',
    'Комикс ждёт подтверждения',
    COALESCE(comic_title, 'Сценарий и промпты готовы. Проверь их перед генерацией изображений.'),
    'generation_run',
    NEW.subject_id,
    '/generation',
    'generation-approval:' || NEW.subject_id
  )
  ON CONFLICT (dedupe_key) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS comic_approval_notification_trigger ON audit_events;
CREATE TRIGGER comic_approval_notification_trigger
AFTER INSERT ON audit_events
FOR EACH ROW
WHEN (NEW.event_type = 'generation.awaiting_approval')
EXECUTE FUNCTION notify_comic_approval_needed();
