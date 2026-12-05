# GMV、订单量、客单价与转化率异动：流量连乘与对冲分解树

## 1. 口径辨析与大促跨期对账
- 明确区分**支付 GMV**（支付成功口径）与**现金流净 GMV**（扣除同期退款后净额），核对比较基期是否为可比日历天数与成熟数据窗口。
- 遇到大盘微幅波动（如整体仅跌 $1\%\sim 2\%$）切勿草率判定平稳，必须先做一级渠道与新老客切分，排查是否存在“单一冲量渠道大涨掩盖核心高价值渠道暴跌”的内部正负对冲。

## 2. 连乘驱动型（`GMV = UV × CVR × AOV` 或 `订单数 × 客单价`）LMDI 无残差分解
设基期 $Y_0 > 0$、当期 $Y_t > 0$，定义对数均值权重 $L(Y_t, Y_0) = \frac{Y_t - Y_0}{\ln Y_t - \ln Y_0}$（若 $Y_t = Y_0$ 取 $Y_0$）：
- **流量/访客效应**：$\Delta Y_{uv} = L(Y_t, Y_0) \cdot \ln(\text{UV}_t / \text{UV}_0)$
- **转化率效应**：$\Delta Y_{cvr} = L(Y_t, Y_0) \cdot \ln(\text{CVR}_t / \text{CVR}_0)$
- **客单价效应**：$\Delta Y_{aov} = L(Y_t, Y_0) \cdot \ln(\text{AOV}_t / \text{AOV}_0)$

各项贡献严格相加等于 $Y_t - Y_0$，消除连环替代顺序偏差。

## 3. 综合客单价与转化率的权重移位（Mix Shift）核查
- 全渠道综合客单价 $\text{AOV} = \sum_i w_i \cdot \text{AOV}_i$（$w_i$ 为子渠道订单量占比）；综合转化率 $\text{CVR} = \sum_i u_i \cdot \text{CVR}_i$（$u_i$ 为子渠道流量占比）。
- 若各子渠道客单价均上涨但全渠道综合客单价下降，须用 Kitagawa 二元分解计算订单权重向低客单渠道（如社区团购/低价快消专场）转移的**结构移位效应**。

## 4. 正负抵消与早停准则
- **单因显著早停**：若第一层按渠道或大区拆解后，单一受损单元同向解释了 $\ge 85\%$ 的总减量且其余单元波动平缓，直接检索该区域/门店同期停业、天气、断电或仓配纪要完成闭环，无需继续展开三四级交叉表。
- **正负对冲穿透**：当存在显著正向冲量（$\Delta Y_i > 0$）与负向拖累（$\Delta Y_j < 0$）相互抵消时，同时报告净变动贡献比与**负向总拖累占比** $\Delta Y_j / \sum_{k: \Delta Y_k < 0} \Delta Y_k$，并对最大负向单元继续下钻客群或品类二级粒度。

## 5. `core` / `ops` 核心表速查与合并 SQL 模板（直接改写，避免逐表试探）
- **核心表与关联键**：`core.order_header`（`tenant_id, order_id, channel_id, region_id, selling_site_id, customer_id, ordered_at, order_date, gross_cent, discount_cent, payable_cent`）、`core.channel`（`tenant_id, channel_id, channel_name`）、`core.order_line` / `core.order_unit`（明细与商品件）、`core.payment`（`tenant_id, payment_id, order_id, region_id, status` 大写 `'SUCCEEDED'`, `amount_cent, attempted_at`）、`core.refund`（`tenant_id, refund_id, order_id, status` 大写 `'SUCCEEDED'`, `refund_type, amount_cent, attempted_at`）、`core.revenue_entry`（`entry_type` 取 `'DELIVERY'`/`'RETURN_ACCEPTED'`, `amount_cent, recognized_at`）、`ops.asset_period_status`（`tenant_id, asset_id, period_start, period_end, status, reason_code`）。可视化图表在 `python_analysis` 中保存至 `chart_path`。
- **单次拉齐双期分渠道支付 GMV 与订单数模板**（注意状态枚举为大写 `'SUCCEEDED'` 且用范围过滤走索引）：
```sql
SELECT to_char(date_trunc('month', p.attempted_at AT TIME ZONE 'Asia/Shanghai'), 'YYYY-MM') AS ym,
       c.channel_name,
       count(DISTINCT oh.order_id) AS paid_orders,
       round((sum(p.amount_cent)/100.0)::numeric, 2) AS paid_gmv_yuan
FROM core.payment p
JOIN core.order_header oh ON oh.tenant_id = p.tenant_id AND oh.order_id = p.order_id
JOIN core.channel c ON c.tenant_id = oh.tenant_id AND c.channel_id = oh.channel_id
WHERE p.status = 'SUCCEEDED'
  AND p.attempted_at >= '2025-07-01T00:00:00+08'
  AND p.attempted_at < '2025-09-01T00:00:00+08'
GROUP BY 1, 2
ORDER BY 2, 1
LIMIT 50;
```
