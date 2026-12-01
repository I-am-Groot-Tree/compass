# 毛利率与毛利额异动：量价本折让与结构移位分解树

## 1. 口径与时间轴先行核对
- 区分**会计确认毛利**（按妥投与退货受理确认收入分录并扣除对应销售成本）与**订单/现金流口径毛利**（按下单或支付时间汇总），避免跨月退货冲减造成假性毛利跳水。
- 若当前账号无成本列读取权限（如缺少商品单位成本访问授权），记录拒绝回执，改用获准的已发布聚合财务指标与促销折让规则分析，明确标注底层批次成本未核验。

## 2. 毛利额（总量型）量-价-折让-成本四因子分解
设基期 $(0)$ 与当期 $(t)$ 的有效销量为 $Q$、吊牌/基准均价为 $P$、单位平均促销折让为 $D$、单位平均销售成本为 $C$，单件净毛利 $g = P - D - C$，总净毛利额 $G = Q \cdot g$：
1. **规模销量效应**：$\Delta G_{vol} = (Q_t - Q_0) \cdot \frac{g_0 + g_t}{2}$
2. **基准售价效应**：$\Delta G_{price} = \frac{Q_0 + Q_t}{2} \cdot (P_t - P_0)$
3. **促销折让效应**：$\Delta G_{disc} = -\frac{Q_0 + Q_t}{2} \cdot (D_t - D_0)$
4. **单位成本效应**：$\Delta G_{cost} = -\frac{Q_0 + Q_t}{2} \cdot (C_t - C_0)$

四项之和恒等于 $\Delta G = G_t - G_0$（零残差），可精准识别“销量增长正向贡献被满减折让加深与进价上涨合力吞噬”的复合场景。

## 3. 净毛利率（比率型）Kitagawa 纯率效应与结构移位二元分解
设子单元 $i$（品类/渠道）在基期与当期的净收入权重为 $w_{i,0}, w_{i,t}$（满足 $\sum_i w_i = 1$），子单元自身净毛利率为 $m_{i,0}, m_{i,t}$，大盘净毛利率 $M = \sum_i w_i m_i$。定义均值 $\bar{w}_i = (w_{i,0} + w_{i,t})/2$，$\bar{m}_i = (m_{i,0} + m_{i,t})/2$，$\bar{M} = (M_0 + M_t)/2$：

- **纯率效应（Rate Effect）**：$\sum_i \bar{w}_i (m_{i,t} - m_{i,0})$ —— 衡量各子品类自身定价、折扣或采购成本变化带来的毛利率增减。
- **结构移位效应（Mix Effect）**：$\sum_i (w_{i,t} - w_{i,0})(\bar{m}_i - \bar{M})$ —— 衡量低毛利引流品或低毛利渠道收入占比扩张对大盘均值的拉低或抬升。

### 辛普森悖论硬判据
当主要子品类自身毛利率持平或上升（纯率效应 $\ge 0$），而整体净毛利率下滑（结构移位效应 $< 0$ 且解释了绝大部分跌幅）时，必须定性为**销售结构向低毛利单元移位（Mix Shift）主导**，禁止归咎于子品类降价或成本失控。

## 4. 沙箱核算与多产物输出范式（`python_analysis` 可用时）
在 `python_analysis` 中读取 `data["rows"]` 计算各子单元 `rate_pp` 与 `mix_pp` 后，可将拆解表写入 `os.path.join(artifacts_dir, "contribution-breakdown.csv")`，将瀑布图保存至 `chart_path`（或 `artifacts_dir/attribution-waterfall.png`），如需正式报告可参照 `templates/attribution_report.md` 写入 `artifacts_dir/attribution-report.md`。

## 5. `core` 核心表速查与合并 CTE 模板（直接改写，避免逐表试探）
- **核心表与关联键**：`core.revenue_entry`（收入分录，`amount_cent`、`recognized_at`、`available_at`）、`core.cost_entry`（成本分录，`amount_cent`、`recognized_at`、`available_at`）、`core.order_unit`（`(tenant_id, order_unit_id)` 关联 `sku_id` 与 `order_id`）、`core.sku` → `core.spu` → `core.category`（`category_name`）、`core.procurement_revision`（采购调价记录）。
- **单次 CTE 拉齐双期分品类收入与成本模板**：
```sql
WITH rev AS (
  SELECT to_char(date_trunc('month', r.recognized_at AT TIME ZONE 'Asia/Shanghai'), 'YYYY-MM') AS ym,
         cat.category_name AS dim, sum(r.amount_cent)/100.0 AS rev_yuan
  FROM core.revenue_entry r
  JOIN core.order_unit u USING(tenant_id, order_unit_id)
  JOIN core.sku sk USING(tenant_id, sku_id)
  JOIN core.spu sp USING(tenant_id, spu_id)
  JOIN core.category cat ON cat.tenant_id = sp.tenant_id AND cat.category_id = sp.category_id
  WHERE to_char(date_trunc('month', r.recognized_at AT TIME ZONE 'Asia/Shanghai'), 'YYYY-MM') IN ('2025-07', '2025-08')
  GROUP BY 1, 2
), cost AS (
  SELECT to_char(date_trunc('month', c.recognized_at AT TIME ZONE 'Asia/Shanghai'), 'YYYY-MM') AS ym,
         cat.category_name AS dim, sum(c.amount_cent)/100.0 AS cost_yuan
  FROM core.cost_entry c
  JOIN core.order_unit u USING(tenant_id, order_unit_id)
  JOIN core.sku sk USING(tenant_id, sku_id)
  JOIN core.spu sp USING(tenant_id, spu_id)
  JOIN core.category cat ON cat.tenant_id = sp.tenant_id AND cat.category_id = sp.category_id
  WHERE to_char(date_trunc('month', c.recognized_at AT TIME ZONE 'Asia/Shanghai'), 'YYYY-MM') IN ('2025-07', '2025-08')
  GROUP BY 1, 2
)
SELECT coalesce(rev.ym, cost.ym) AS ym, coalesce(rev.dim, cost.dim) AS dim,
       round(coalesce(rev.rev_yuan, 0)::numeric, 2) AS rev_yuan,
       round(coalesce(cost.cost_yuan, 0)::numeric, 2) AS cost_yuan,
       round((coalesce(rev.rev_yuan, 0) - coalesce(cost.cost_yuan, 0))::numeric, 2) AS gp_yuan
FROM rev FULL OUTER JOIN cost USING(ym, dim)
ORDER BY dim, ym;
```
