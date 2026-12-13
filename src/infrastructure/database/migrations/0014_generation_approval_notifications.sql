CREATE OR REPLACE FUNCTION notify_comic_approval_needed()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  INSERT INTO notifications (type, title, description, link, dedupe_key)
  VALUES (
    'warning',
    'Комикс ждёт подтверждения',
    left(COALESCE(
      NULLIF(NEW.metadata ->> 'title', ''),
      'Сценарий и промпты готовы. Проверь их перед генерацией изображений.'
    ), 500),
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
