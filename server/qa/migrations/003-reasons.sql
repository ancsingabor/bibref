-- Records why an answer was withheld, without any question, source or answer text.
-- Apply after 001-qa.sql and 002-runtime.sql, as the same migration owner.
BEGIN;
SET LOCAL search_path = qa, pg_catalog;
ALTER TABLE qa.operation ADD COLUMN reason text
  CHECK (reason IN ('no_matching_source','size_limit','empty_draft','invalid_citation','failed_verification')),
  ADD CHECK (reason IS NULL OR status='abstained' OR (status='failed' AND reason='size_limit'));

-- Version 2 keeps Q&A disabled when the server and schema do not match.
ALTER TABLE qa.control DROP CONSTRAINT control_schema_version_check;
UPDATE qa.control SET schema_version=2;
ALTER TABLE qa.control ADD CONSTRAINT control_schema_version_check CHECK (schema_version = 2);
CREATE OR REPLACE FUNCTION available(c control, context jsonb, stamp timestamptz) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, qa AS $$
  SELECT coalesce(c.enabled AND c.halt_reason IS NULL AND c.schema_version=2
    AND c.epoch=context->>'epoch' AND c.canonical_origin=context->>'origin'
    AND c.corpus_version=context->>'corpus' AND c.price_version=context->>'price'
    AND stamp<(context->>'expires')::timestamptz,false)
$$;

DROP FUNCTION runtime_finish(uuid,uuid,text,text,bytea,integer);
CREATE FUNCTION runtime_finish(op uuid, fence_value uuid, epoch_value text, outcome text, encrypted bytea, key_version_value integer, reason_value text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, qa SET TimeZone = 'UTC' AS $$
DECLARE
  c qa.control := qa.lock_control(); o qa.operation; a qa.browser_day;
  stamp timestamptz := clock_timestamp(); total bigint; confirmed_count integer;
BEGIN
  IF c.epoch IS DISTINCT FROM epoch_value OR outcome NOT IN ('answered','abstained','failed') THEN RETURN NULL; END IF;
  -- Every declined question has one known reason; an answer has none.
  IF (outcome='answered' AND reason_value IS NOT NULL)
    OR (outcome='abstained' AND coalesce(reason_value,'') NOT IN
      ('no_matching_source','size_limit','empty_draft','invalid_citation','failed_verification'))
    OR (outcome='failed' AND coalesce(reason_value,'size_limit')<>'size_limit') THEN RETURN NULL; END IF;
  SELECT * INTO o FROM qa.operation WHERE id=op AND fence=fence_value AND epoch=c.epoch
    AND deadline_at>stamp AND status IN ('reserved','generating','verifying');
  IF NOT FOUND OR EXISTS(SELECT FROM qa.dispatch WHERE operation_id=op AND state IN ('sent','uncertain')) THEN RETURN NULL; END IF;
  SELECT coalesce(sum(confirmed),0),count(*) FILTER (WHERE state='confirmed') INTO total,confirmed_count
    FROM qa.dispatch WHERE operation_id=op;
  IF outcome='answered' AND confirmed_count<>2 THEN RETURN NULL; END IF;
  UPDATE qa.browser_day SET reserved=reserved-1,completed=completed+CASE WHEN outcome='failed' THEN 0 ELSE 1 END
    WHERE browser=o.browser AND day=o.day RETURNING * INTO STRICT a;
  INSERT INTO qa.receipt(operation_id,ciphertext,key_version,expires_at,allowance)
    VALUES(op,encrypted,key_version_value,stamp+interval '24 hours',
      jsonb_build_object('remaining',3-a.completed-a.reserved,'resetAt',(o.day+1)::timestamptz));
  UPDATE qa.operation SET status=outcome,reason=reason_value,settled=total,expires_at=stamp+interval '24 hours' WHERE id=op;
  UPDATE qa.month_ledger SET reserved=reserved-o.maximum,settled=settled+total WHERE month=o.month;
  UPDATE qa.control SET active_count=active_count-1 WHERE id=1;
  RETURN jsonb_build_object('remaining',3-a.completed-a.reserved,'resetAt',(o.day+1)::timestamptz);
END $$;
REVOKE ALL ON FUNCTION qa.runtime_finish(uuid,uuid,text,text,bytea,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION qa.runtime_finish(uuid,uuid,text,text,bytea,integer,text) TO bibref_qa_runtime;

-- Totals for the owner only; the server's login cannot read them.
CREATE VIEW qa.withheld_reasons AS
  SELECT day,language,reason,count(*) AS total FROM qa.operation WHERE reason IS NOT NULL GROUP BY day,language,reason;
REVOKE ALL ON qa.withheld_reasons FROM PUBLIC;
COMMIT;
