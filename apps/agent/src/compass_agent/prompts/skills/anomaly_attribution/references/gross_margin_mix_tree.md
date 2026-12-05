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

## 4. 沙箱核算与图表产物（`python_analysis` 可用时）
计算各子单元 `rate_pp` 与 `mix_pp` 后，将定量拆解字典赋给 `result`，并用 `matplotlib` 绘图保存至预注入路径 `chart_path`（`plt.savefig(chart_path, dpi=150, bbox_inches="tight")`）以归档 PNG 产物。

## 5. 授权取数优先级与单次 CTE 模板（禁止反复扫描 `information_schema`）
- **取数铁律**：
  1. **首选授权指标**：先调用 `resolve_semantics` + `query_metric` 拉取 `finance.gross_profit`、`finance.net_revenue`、`finance.gross_margin` 等已发布毛利指标（按品类/渠道切分）。
  2. **直连 SQL 成本边界**：普通分析师账号（如 `_a_all` / `_a_east`）默认无 `core.cost_entry`、`core.cost_period` 及 `inventory_lot.unit_cost_cent` 读取权限。若 `query_metric` 已返回毛利数据，或 `core.cost_entry` 返回无权限，**严禁遍历 `information_schema` 猜测其他成本列**；若工作区存在多个数据库连接，首次定位含 `core.revenue_entry` 的 Retail 连接后后续统一传入该 `connection_id`。
  3. **核心表结构**：`core.revenue_entry`(`tenant_id, order_unit_id, region_id, entry_type` 取 `'DELIVERY'`/`'RETURN_ACCEPTED'`, `quantity_delta, amount_cent, recognized_at`)、`core.order_unit`(`tenant_id, order_unit_id, order_id, sku_id, gross_cent, discount_cent, net_cent`)、`core.order_header`(`tenant_id, order_id, channel_id, region_id, ordered_at`)、`core.channel`(`tenant_id, channel_id, channel_name`)、`core.sku`(`tenant_id, sku_id, spu_id`) → `core.spu`(`tenant_id, spu_id, category_id, spu_name`) → `core.category`(`tenant_id, category_id, category_name`)；完备性表 `ops.source_watermark`(`tenant_id, source_system, complete_through, status`)、`ops.asset_period_status`(`tenant_id, asset_id, period_start, period_end, status, reason_code`)。
- **单次 CTE 拉齐双期分品类确认净收入、吊牌额与折让结构模板**（直连 `core` 默认可用，显式 `ON`）：
```sql
SELECT to_char(date_trunc('month', r.recognized_at AT TIME ZONE 'Asia/Shanghai'), 'YYYY-MM') AS ym,
       cat.category_name AS dim,
       sum(r.quantity_delta) AS net_qty,
       round(sum(r.amount_cent)/100.0, 2) AS rev_yuan,
       round(sum(u.gross_cent * r.quantity_delta)/100.0, 2) AS gross_yuan,
       round(sum(u.discount_cent * r.quantity_delta)/100.0, 2) AS discount_yuan
FROM core.revenue_entry r
JOIN core.order_unit u ON u.tenant_id = r.tenant_id AND u.order_unit_id = r.order_unit_id
JOIN core.sku sk ON sk.tenant_id = u.tenant_id AND sk.sku_id = u.sku_id
JOIN core.spu sp ON sp.tenant_id = sk.tenant_id AND sp.spu_id = sk.spu_id
JOIN core.category cat ON cat.tenant_id = sp.tenant_id AND cat.category_id = sp.category_id
WHERE r.recognized_at >= '2025-07-01T00:00:00+08' AND r.recognized_at < '2025-09-01T00:00:00+08'
  AND r.entry_type IN ('DELIVERY', 'RETURN_ACCEPTED')
GROUP BY 1, 2
ORDER BY dim, ym
LIMIT 50;
```
