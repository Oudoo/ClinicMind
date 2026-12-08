-- Inventory: the supplies each branch keeps, and every movement of them.

-- CreateEnum
CREATE TYPE "StockCategory" AS ENUM ('CONSUMABLES', 'MEDICINES', 'INJECTABLES', 'KITS', 'DEVICE', 'SKINCARE', 'CLEANING', 'OFFICE', 'OTHER');

-- CreateEnum
CREATE TYPE "StockMovementKind" AS ENUM ('RECEIVED', 'USED', 'ADJUSTED', 'WASTED');

-- AlterEnum
ALTER TYPE "NotificationKind" ADD VALUE 'STOCK_LOW';

-- CreateTable
CREATE TABLE "stock_items" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sku" TEXT,
    "category" "StockCategory" NOT NULL DEFAULT 'CONSUMABLES',
    "unit" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "value" INTEGER NOT NULL DEFAULT 0,
    "minLevel" INTEGER NOT NULL DEFAULT 0,
    "maxLevel" INTEGER,
    "supplierId" TEXT,
    "archivedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stock_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_movements" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "kind" "StockMovementKind" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitCost" INTEGER,
    "valueChange" INTEGER NOT NULL,
    "quantityAfter" INTEGER NOT NULL DEFAULT 0,
    "valueAfter" INTEGER NOT NULL DEFAULT 0,
    "overLimit" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_movements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "stock_items_tenantId_clinicId_idx" ON "stock_items"("tenantId", "clinicId");

-- CreateIndex
CREATE UNIQUE INDEX "stock_items_tenantId_clinicId_name_key" ON "stock_items"("tenantId", "clinicId", "name");

-- CreateIndex
CREATE INDEX "stock_movements_tenantId_itemId_occurredAt_idx" ON "stock_movements"("tenantId", "itemId", "occurredAt");

-- CreateIndex
CREATE INDEX "stock_movements_tenantId_occurredAt_idx" ON "stock_movements"("tenantId", "occurredAt");

-- AddForeignKey
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "clinics"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "stock_items"("id") ON DELETE NO ACTION ON UPDATE CASCADE;


-- What each row can be.
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_name" CHECK (length(btrim("name")) BETWEEN 1 AND 120);
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_unit" CHECK (length(btrim("unit")) BETWEEN 1 AND 30);
-- Never less than nothing on hand, and nothing on hand is worth nothing.
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_on_hand" CHECK ("quantity" >= 0 AND "value" >= 0 AND ("quantity" > 0 OR "value" = 0));
-- The alarm level, and the limit above it when there is one.
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_levels" CHECK ("minLevel" >= 0 AND ("maxLevel" IS NULL OR "maxLevel" > "minLevel"));
-- Archived only once nothing is left: what is on hand stays in the lists and the totals.
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_archived" CHECK ("archivedAt" IS NULL OR "quantity" = 0);
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_quantity" CHECK ("quantity" <> 0);
-- A receipt comes in at its cost; use and waste go out; a count correction goes either way, its value with it.
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_kind" CHECK (
  CASE "kind"
    WHEN 'RECEIVED' THEN "quantity" > 0 AND "unitCost" IS NOT NULL AND "unitCost" >= 0 AND "valueChange" = "quantity"::bigint * "unitCost"
    WHEN 'ADJUSTED' THEN "unitCost" IS NULL AND (("quantity" > 0 AND "valueChange" >= 0) OR ("quantity" < 0 AND "valueChange" <= 0))
    ELSE "quantity" < 0 AND "unitCost" IS NULL AND "valueChange" <= 0
  END
);
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_over_limit" CHECK (NOT "overLimit" OR "kind" = 'RECEIVED');
-- A count correction and a write-off say why.
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_reason" CHECK ("kind" NOT IN ('ADJUSTED', 'WASTED') OR length(btrim(COALESCE("note", ''))) >= 3);

-- Row-level security, as on every clinic table (src/lib/db.ts). The application role's rights come from
-- the default privileges set when the role was made (20261028233000_application_role): nothing to grant here.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_items', 'stock_movements'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant())', t);
  END LOOP;
END $$;

-- A movement is never changed or deleted: a mistake is corrected by another movement. Each one is applied to
-- its item here, one at a time (the item's row is locked first), so what is on hand is always the sum of the
-- movements: never more out than is on hand, never a value below zero, nothing for an archived item.
-- Everything is allowed under the audit log's opt-in, set when a whole tenant is removed.
CREATE OR REPLACE FUNCTION stock_movements_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE i record; q integer; v integer;
BEGIN
  IF current_setting('app.allow_audit_delete', true) = 'on' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'a stock movement is never changed or deleted: correct it with another movement'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT "tenantId", quantity, value, "archivedAt" INTO i FROM "stock_items" WHERE id = NEW."itemId" FOR UPDATE;
  IF NOT FOUND OR i."tenantId" IS DISTINCT FROM NEW."tenantId" THEN
    RAISE EXCEPTION 'a stock movement is for an item of its own clinic'
      USING ERRCODE = 'check_violation';
  END IF;
  IF i."archivedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'an archived item takes no movement'
      USING ERRCODE = 'check_violation';
  END IF;
  q := i.quantity + NEW.quantity;
  v := i.value + NEW."valueChange";
  IF q < 0 THEN
    RAISE EXCEPTION 'no more goes out than is on hand'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v < 0 OR (q = 0 AND v <> 0) THEN
    RAISE EXCEPTION 'what is on hand is never worth less than nothing, and nothing on hand is worth nothing'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW."quantityAfter" := q;
  NEW."valueAfter" := v;
  UPDATE "stock_items" SET quantity = q, value = v WHERE id = NEW."itemId";
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS stock_movements_guard ON "stock_movements";
CREATE TRIGGER stock_movements_guard
  BEFORE INSERT OR UPDATE OR DELETE ON "stock_movements"
  FOR EACH ROW EXECUTE FUNCTION stock_movements_guard();

-- An item is never deleted: it is archived. It starts with nothing on hand, and what is on hand changes only
-- when a movement is applied (the trigger above, one level down); it keeps its clinic, its branch and where it
-- came from.
CREATE OR REPLACE FUNCTION stock_items_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('app.allow_audit_delete', true) = 'on' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a stock item is never deleted: archive it'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.quantity <> 0 OR NEW.value <> 0 THEN
      RAISE EXCEPTION 'a stock item starts with nothing on hand: receive what there is'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW."tenantId", NEW."clinicId", NEW."createdById", NEW."createdAt")
     IS DISTINCT FROM (OLD."tenantId", OLD."clinicId", OLD."createdById", OLD."createdAt") THEN
    RAISE EXCEPTION 'a stock item keeps its clinic, its branch and where it came from'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.quantity, NEW.value) IS DISTINCT FROM (OLD.quantity, OLD.value) AND pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'what is on hand changes only through a stock movement'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS stock_items_guard ON "stock_items";
CREATE TRIGGER stock_items_guard
  BEFORE INSERT OR UPDATE OR DELETE ON "stock_items"
  FOR EACH ROW EXECUTE FUNCTION stock_items_guard();
