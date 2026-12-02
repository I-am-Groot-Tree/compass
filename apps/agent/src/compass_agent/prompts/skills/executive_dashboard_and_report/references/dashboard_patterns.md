# 布局与数据绑定

普通看板只需标题和查询句柄。首次查询返回日期、渠道、销售额时，脚本会生成 KPI 和趋势。为渠道、区域等维度保留列，筛选器会使用这些列。库存清单、去重人数与排名保留为最新截面。

需要精确布局时，datasets 是对象，每个键为业务自定的数据集 ID。值支持 source_query_id、kind、date_column、dimensions、metrics、ratios 和 retention_days。kind 取 timeseries_cube 或 snapshot_table。source_query_id 使用本次工具返回的句柄。ratios 将比率名映射到两个基础度量名字，如 {"净毛利率":["毛利额","销售额"]}。刷新和筛选都以汇总后的基础量重算比率。净 ROI 可由 SQL 提供扣除退货和相关成本后的净收益及投入两个原子量。

default_window_days 指定相对最新事实日的默认窗口天数。脚本保留窗口外事实供用户另选时段。KPI 的 reduce 可取 sum（选中窗口总计）或 avg（每日先合并已选维度，对有事实的各天求算术平均），比率先按日重算再平均。报告使用 card_values 对应卡片的默认窗口数值。

cards 可按需指定 card_id、type、title、dataset_id、metric_keys、metrics、callout 和 span。metrics 内的每项以 key 关联结果，可声明 label、unit 和 polarity（up_good 或 down_good）。百分比指标的底层数值用小数。图表类型有 kpi_card、trend_line、dual_axis_combo、stacked_composition、ranking_table。双轴图可搭配销售额与毛利率。排名表优先使用最近截面；在时间序列上排名时，用 group_by 指定已返回的业务维度，如 channel。按业务目标选图，不必集齐组件。

同一张卡若注明 total_key 和 part_keys，校验器会逐行执行总计与分项求和校验。报告可使用 [[ref:卡片 ID:指标名|展示值]] 标记可溯源数字，百分比展示值带百分号。校验结果提示可读性与数值偏差。工作区配方 dashboard_recipes.json 用分类名映射 required_metrics 和 required_card_types 数组。

渠道示例采用按日和渠道汇总的销售额、毛利额为立方体，另配最新重点渠道列表。库存示例可将仓区、商品、可售件数、库龄段组成一份截面，按仓区或库龄筛选。高基数单品明细优先放截面。同比和环比以相同口径、可比时间窗的当前与基期原子量计算。

用户点名毛利率时，优先保留毛利和销售额两个基础列。脚本按汇总分子除以汇总分母计算，联动相同日期与维度。明确请求双轴时将金额和比率分轴展示。其他比率可在 ratios 中声明，或在请求中明确写出 ratio_name = numerator / denominator 并输出两个基础列。显式日均要求使用每日先合并维度后的均值。
