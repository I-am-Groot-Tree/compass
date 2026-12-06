-- 第 32 课普通 Chat 的合成经营日报，使用 PostgreSQL 17 / psql 装载。
-- 前提：单独的空库，库名以 compass_retail_test_l32_ 开头；预建专用只读登录账号，
-- 无其他角色成员资格，设置 default_transaction_read_only=on。用库所有者执行。
-- psql -X -v sample_reader=compass_l32_reader -d compass_retail_test_l32_class -f retail-sample.sql
-- 复现某次课的数据时，追加 -v as_of=2026-12-06；省略时生成至数据库当前日期。
\set ON_ERROR_STOP on
\if :{?as_of}
\else
SELECT current_date::text AS as_of \gset
\endif

BEGIN;

SELECT current_database() AS sample_database \gset
SELECT set_config('compass_l32.sample_reader', :'sample_reader', true);

DO $fixture$
DECLARE
    reader pg_roles;
BEGIN
    IF NOT starts_with(current_database(), 'compass_retail_test_l32_')
       OR EXISTS (SELECT FROM information_schema.tables
                  WHERE table_schema NOT IN ('pg_catalog', 'information_schema')) THEN
        RAISE EXCEPTION '请连接独立的空测试库 compass_retail_test_l32_*';
    END IF;

    SELECT * INTO STRICT reader
    FROM pg_roles
    WHERE rolname = current_setting('compass_l32.sample_reader');

    IF reader.rolname = current_user OR NOT reader.rolcanlogin OR reader.rolsuper
       OR reader.rolcreatedb OR reader.rolcreaterole OR reader.rolbypassrls OR reader.rolreplication
       OR EXISTS (SELECT FROM pg_auth_members WHERE member = reader.oid)
       OR NOT COALESCE('default_transaction_read_only=on' = ANY(reader.rolconfig), false) THEN
        RAISE EXCEPTION 'sample_reader 需要专用只读登录角色';
    END IF;
END;
$fixture$;

REVOKE ALL ON DATABASE :"sample_database" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"sample_database" TO :"sample_reader";
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

CREATE SCHEMA core;

CREATE TABLE core.channel (
    tenant_id integer NOT NULL,
    channel_id integer PRIMARY KEY,
    channel_name text NOT NULL
);
CREATE TABLE core.spu (
    tenant_id integer NOT NULL,
    spu_id integer PRIMARY KEY,
    category_name text NOT NULL
);
CREATE TABLE core.sku (
    tenant_id integer NOT NULL,
    sku_id integer PRIMARY KEY,
    spu_id integer REFERENCES core.spu,
    sku_name text NOT NULL
);
CREATE TABLE core.channel_product_daily (
    tenant_id integer NOT NULL,
    business_date date NOT NULL,
    region_name text NOT NULL,
    channel_id integer REFERENCES core.channel,
    sku_id integer REFERENCES core.sku,
    paid_orders integer NOT NULL,
    net_sales_yuan numeric(16,2) NOT NULL,
    gross_profit_yuan numeric(16,2) NOT NULL,
    refund_yuan numeric(16,2) NOT NULL,
    on_time_orders integer NOT NULL,
    PRIMARY KEY (business_date, region_name, channel_id, sku_id)
);
COMMENT ON TABLE core.channel_product_daily IS
    '经营日报，按营业日、大区、渠道及商品汇总。金额为人民币元，净销售额已扣除退款。当前月与前月均有数据。';

INSERT INTO core.channel VALUES (101, 1, '直营'), (101, 2, '线上');
INSERT INTO core.spu VALUES (101, 1, '日用百货');
INSERT INTO core.sku VALUES (101, 1, 1, '日用品标准装');

WITH bounds AS (
    SELECT :'as_of'::date AS as_of, date_trunc('month', :'as_of'::date)::date AS month_start
), daily AS (
    SELECT day::date AS business_date, region_name, channel_id,
           35 + extract(day FROM day)::int % 8 + channel_id * 5 + region_id * 2
               + CASE WHEN day >= month_start THEN 3 * region_id ELSE 0 END AS orders,
           94.50 + channel_id * 3 - region_id AS price,
           0.23 + channel_id * 0.013 - region_id * 0.011 AS margin,
           0.018 + region_id * 0.006 AS refund_rate,
           0.98 - region_id * 0.017 AS on_time_rate
    FROM bounds
    CROSS JOIN LATERAL generate_series(month_start - interval '1 month', as_of, interval '1 day') AS d(day)
    CROSS JOIN (VALUES ('华东', 1), ('华南', 2)) AS regions(region_name, region_id)
    CROSS JOIN generate_series(1, 2) AS channels(channel_id)
)
INSERT INTO core.channel_product_daily
SELECT 101, business_date, region_name, channel_id, 1, orders, orders * price,
       round(orders * price * margin, 2), round(orders * price * refund_rate, 2),
       round(orders * on_time_rate)
FROM daily;

ALTER TABLE core.channel ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.spu ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.sku ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.channel_product_daily ENABLE ROW LEVEL SECURITY;
CREATE POLICY class_scope ON core.channel FOR SELECT TO :"sample_reader" USING (tenant_id = 101);
CREATE POLICY class_scope ON core.spu FOR SELECT TO :"sample_reader" USING (tenant_id = 101);
CREATE POLICY class_scope ON core.sku FOR SELECT TO :"sample_reader" USING (tenant_id = 101);
CREATE POLICY class_scope ON core.channel_product_daily FOR SELECT TO :"sample_reader" USING (tenant_id = 101);

GRANT USAGE ON SCHEMA core TO :"sample_reader";
GRANT SELECT ON ALL TABLES IN SCHEMA core TO :"sample_reader";
ANALYZE core.channel_product_daily;

SELECT date_trunc('month', business_date)::date AS month_start, region_name,
       min(business_date) AS first_day, max(business_date) AS last_day,
       count(*) AS daily_rows, sum(paid_orders) AS paid_orders, sum(net_sales_yuan) AS net_sales_yuan
FROM core.channel_product_daily
GROUP BY 1, 2
ORDER BY 1, 2;

COMMIT;
