-- Full-Text Search (FTS5) for instant catalog & barcode lookup across thousands of SKUs

CREATE VIRTUAL TABLE IF NOT EXISTS products_fts USING fts5(
    product_id UNINDEXED,
    name,
    barcode,
    tokenize = 'unicode61'
);

CREATE TRIGGER IF NOT EXISTS trg_products_fts_insert
AFTER INSERT ON products
WHEN NEW.deleted_at IS NULL
BEGIN
    INSERT INTO products_fts(product_id, name, barcode)
    VALUES (NEW.id, NEW.name, COALESCE(NEW.barcode, ''));
END;

CREATE TRIGGER IF NOT EXISTS trg_products_fts_update
AFTER UPDATE ON products
BEGIN
    DELETE FROM products_fts WHERE product_id = OLD.id;
    INSERT INTO products_fts(product_id, name, barcode)
    SELECT NEW.id, NEW.name, COALESCE(NEW.barcode, '')
    WHERE NEW.deleted_at IS NULL;
END;

CREATE TRIGGER IF NOT EXISTS trg_products_fts_delete
AFTER DELETE ON products
BEGIN
    DELETE FROM products_fts WHERE product_id = OLD.id;
END;
