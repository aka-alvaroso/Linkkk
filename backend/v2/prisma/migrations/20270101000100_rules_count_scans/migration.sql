-- Rules with a number of visits add up clicks and scans.
ALTER TABLE "LinkRule" ADD COLUMN "countsScans" BOOLEAN NOT NULL DEFAULT true;

-- Rules that only notify and whose number is already behind just because of the
-- earlier scans keep counting clicks, so that they don't go off all at once nor
-- miss the exact number they wait for.
UPDATE "LinkRule" r
SET "countsScans" = false
FROM "Link" l
WHERE l."id" = r."linkId"
  AND r."actionType" = 'notify'
  AND (r."elseActionType" IS NULL OR r."elseActionType" = 'notify')
  AND EXISTS (
    SELECT 1
    FROM "RuleCondition" c
    WHERE c."ruleId" = r."id"
      AND c."field" = 'access_count'
      AND CASE WHEN jsonb_typeof(c."value") = 'number' THEN
        CASE c."operator"
          WHEN 'greater_than' THEN
            l."accessCount" <= (c."value")::numeric
            AND l."accessCount"::bigint + l."scanCount" > (c."value")::numeric
          WHEN 'equals' THEN
            l."accessCount" <= (c."value")::numeric
            AND l."accessCount"::bigint + l."scanCount" > (c."value")::numeric
          WHEN 'less_than' THEN
            l."accessCount" < (c."value")::numeric
            AND l."accessCount"::bigint + l."scanCount" >= (c."value")::numeric
          ELSE false
        END
      ELSE false END
  );
