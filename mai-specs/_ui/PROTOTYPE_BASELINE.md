# Compass 静态 HTML 原型基线

> 本文件供 `mai-specs/NNN-*/spec/prototype/` 静态高保真原型直接复用，无需重复扫描前端源码。

## 1. 宿主样式依据（已核验）
- Token 与组件样式：`apps/web/src/app/ui-system.css`、`apps/web/src/app/globals.css`
- 导航外壳与页面目录：`apps/web/src/components/shell/app-shell.tsx`、`apps/web/src/lib/page-catalog.ts`
- 核心色板：画布 `#f8f9f6`、卡片 `#ffffff`、主色深松绿 `#1c5145`（柔底 `#e5eee7`）、引用暖橙 `#c2410c`（柔底 `#fff1e6`）、边框 `#dce2da`、危险 `#a34236`、告警 `#745018`。

## 2. 引入配方
- 原型路径：`mai-specs/NNN-<slug>/spec/prototype/index.html`
- 样式引用：`<link rel="stylesheet" href="../../../_ui/base.css">`（支持 `file://` 直接打开；单文件外发时内联）
- 布局骨架：`.app-shell` = 左侧 60px `.rail` + 248px `.secondary-nav` + `.main-area`，底部固定深色 `.proto-bar` 与业务 UI 视觉隔离。

## 3. 最小外壳与状态栏片段
```html
<div class="app-shell">
  <aside class="rail" aria-label="主导航">...</aside>
  <nav class="secondary-nav" aria-label="子导航">...</nav>
  <main class="main-area">...</main>
</div>
<div class="proto-bar" role="region" aria-label="原型状态切换栏">
  <div class="proto-bar-group"><span class="proto-label">STATE</span>...</div>
  <span class="proto-disclaimer">静态演示原型 · 未接通真实接口</span>
</div>
```

## 4. 减法与术语守则
- 不添加营销横幅、装饰 Emoji、凑数 KPI 卡片或冗余说明段；仅在权限边界与不可逆操作处保留直接约束。
- 按钮使用“动词 + 对象”（如“新增记忆”“保存记忆”“删除记忆”）；记忆管理页面收敛为两页：`个人设置 → 我的记忆 (settings/memory)`、`记忆与资产 → 记忆治理 (admin/memory/memories)`，均采用 AI-Native 单列表增删改查与标签过滤，不设独立人工候选审批台。
