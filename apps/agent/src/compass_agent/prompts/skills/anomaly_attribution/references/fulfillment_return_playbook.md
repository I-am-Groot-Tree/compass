# 退货率、退款额与履约异常排查手册

## 1. 退货与退款时间错配先行校验
- 核实退货率分母与分子归属口径：**下单归属期退货率**（同批订单最终退货占比，需留足成熟观察窗口）与**当期受理退货率**（当期退货单除以当期成交单，易受上月大促退货洪峰滞后冲高影响）。
- 若异常紧随大促脉冲之后出现，先核对历史订单跨期退货占比，排除纯账期错配假象。

## 2. 综合退货率的“品类/渠道结构效应 vs 单品质量异常”二分法
全站或大区综合退货率 $R = \sum_i w_i r_i$（$w_i$ 为子品类或子渠道成交占比，$r_i$ 为子单元退货率）：
1. **高退货结构放量（Mix Effect）**：女装、鞋靴或直播冲动消费专场天然基础退货率高；若其成交占比翻倍，即使各品类退货率未恶化，大盘综合退货率也会显著抬升。
2. **单品/批次异常跳升（Rate Effect）**：若纯率效应占主导，继续按 `品类 → 店铺/供应商 → Top 异常 SKU → 退货原因码` 下钻：
   - **尺码偏码 / 货描不符**：退货原因集中在尺码不合、图文色差，转化端往往伴随评价关键词恶化；
   - **批次质检 / 包装破损**：特定生产批次或单一履约仓发出的订单破损率骤增；
   - **仓配延迟 / 缺货拒收**：发货超时、揽收停滞导致未收货仅退款激增，需同步核查对应履约仓公告；
   - **结算或支付链路异常**：若表现为下单至支付转化率骤降且集中于高客单或特定支付方式，优先排查支付网关、分期通道或优惠券核销故障复盘文档。

## 3. 跨源证据对齐要求
检索质检召回通报、尺码改版通知、仓配停运或支付网关故障纪要时，必须核对受影响 SKU 编码段、仓库覆盖区域与故障起止时间窗是否与异常订单集合精确重合。

## 4. `core` 核心表速查与合并 SQL 模板（直接改写，避免逐表试探）
- **核心表与关联键**：`core.refund`（退款/退货记录，`tenant_id, order_id, region_id, amount_cent, status` 大写 `'SUCCEEDED'`, `refund_type, attempted_at`）、`core.payment`（`status` 大写 `'SUCCEEDED'`, `amount_cent, attempted_at`）、`core.order_header`（`tenant_id, order_id, channel_id, region_id, ordered_at, order_date, payable_cent`）、`core.channel`（`tenant_id, channel_id, channel_name`）、`core.order_unit`（`tenant_id, order_unit_id, order_id, sku_id, net_cent`）、`core.stock_allocation_attempt`（`site_id, region_id, sku_id, requested_qty, available_before_qty, outcome, attempted_at`）、`core.inventory_document` & `core.inventory_document_line`、`core.sku` → `core.spu` → `core.category`。可视化拆解图在 `python_analysis` 中统一保存至 `chart_path`。
- **单次 CTE 排查按日锁库失败模板**：
```sql
SELECT (attempted_at AT TIME ZONE 'Asia/Shanghai')::date AS dt,
       site_id, outcome, count(*) AS attempts,
       sum(requested_qty) AS req_qty, min(available_before_qty) AS min_avail
FROM core.stock_allocation_attempt
WHERE sku_id = 435 AND attempted_at >= '2025-09-01T00:00:00+08' AND attempted_at < '2025-09-16T00:00:00+08'
GROUP BY 1, 2, 3
ORDER BY 1, 2;
```
