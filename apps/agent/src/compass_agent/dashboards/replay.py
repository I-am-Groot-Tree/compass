"""Bind the calendar window of an already-authorized SELECT to its refresh date."""

import re
from dataclasses import dataclass
from datetime import date, timedelta
from typing import TypeGuard

from pglast import ast, parse_sql
from pglast.enums import A_Expr_Kind, BoolExprType, SQLValueFunctionOp
from pglast.stream import RawStream
from pglast.visitors import Visitor

from compass_agent.tools.builtin.database_query import parse_read_sql

DAY = timedelta(days=1)


class UnboundRefreshWindow(ValueError):
    """A temporal expression cannot safely be moved while preserving the source plan."""


def nodes(root):
    if isinstance(root, tuple):
        for item in root:
            yield from nodes(item)
    elif isinstance(root, ast.Node):
        yield root
        for field in root:
            yield from nodes(getattr(root, field))


def _last_name(parts) -> str | None:
    if not parts or not isinstance(parts[-1], ast.String):
        return None
    value = parts[-1].sval
    return value if isinstance(value, str) else None


def _column(expr):
    if isinstance(expr, ast.TypeCast):
        expr = expr.arg
    return _last_name(expr.fields) if isinstance(expr, ast.ColumnRef) else None


def _literal(expr) -> tuple[ast.String, date] | None:
    if isinstance(expr, ast.TypeCast):
        if not expr.typeName or _last_name(expr.typeName.names) != "date":
            return None
        expr = expr.arg
    if (
        isinstance(expr, ast.A_Const)
        and isinstance(expr.val, ast.String)
        and isinstance(expr.val.sval, str)
    ):
        try:
            day = date.fromisoformat(expr.val.sval)
            if expr.val.sval == day.isoformat():
                return expr.val, day
        except ValueError:
            pass
    return None


def _is_temporal(column, declared) -> TypeGuard[str]:
    return isinstance(column, str) and (
        column == declared
        or column in {"date", "day", "dt", "stat_date", "business_date", "biz_date"}
        or column.endswith(("_date", "_day"))
    )


@dataclass
class Bound:
    column: str
    op: str
    literal: ast.String
    original: date
    offset: int
    predicate: ast.A_Expr


def _bounds(expression, declared):
    if not isinstance(expression, ast.A_Expr):
        return []
    column = _column(expression.lexpr)
    if (
        expression.kind == A_Expr_Kind.AEXPR_BETWEEN
        and isinstance(expression.rexpr, tuple)
        and len(expression.rexpr) == 2
        and _is_temporal(column, declared)
    ):
        low, high = (_dated_value(v) for v in expression.rexpr)
        if low and high:
            return [Bound(column, ">=", *low, expression), Bound(column, "<=", *high, expression)]
    if expression.kind == A_Expr_Kind.AEXPR_OP:
        op = _last_name(expression.name)
        reverse = {"=": "=", "<": ">", "<=": ">=", ">": "<", ">=": "<="}
        if op not in reverse:
            return []
        lvalue = _dated_value(expression.rexpr)
        if not lvalue:
            lvalue = _dated_value(expression.lexpr)
            column = _column(expression.rexpr)
            op = reverse[op]
        if lvalue and _is_temporal(column, declared):
            return [Bound(column, op, *lvalue, expression)]
    return []


def snapshot_as_of(plan) -> date | None:
    """Extract a provable source reporting cutoff for a result that omits its date column."""
    try:
        if plan.get("kind") == "metric_query":
            # The semantic execution API uses half-open date intervals.
            return date.fromisoformat(plan["parameters"]["end"]) - DAY
        if plan.get("kind") != "sql_query":
            return None
        statement = parse_sql(parse_read_sql(plan["sql"])[0])[0].stmt
        if not isinstance(statement, ast.SelectStmt) or not statement.whereClause:
            return None
        clauses = [statement.whereClause]
        bounds = []
        while clauses:
            clause = clauses.pop()
            if isinstance(clause, ast.BoolExpr) and clause.boolop == BoolExprType.AND_EXPR:
                clauses.extend(clause.args or ())
            else:
                bounds.extend(_bounds(clause, None))
        # A date that happens to occur in a join, a nested subquery, a disjunction,
        # or an unrelated customer attribute is not a reporting cutoff.
        business_days = {
            "stat_date",
            "business_date",
            "biz_date",
            "snapshot_date",
            "as_of_date",
            "inventory_date",
            "report_date",
            "date",
            "dt",
            "day",
        }
        temporal = [b for b in bounds if b.column in business_days]
        if len({b.column for b in temporal}) != 1:
            return None
        return min(
            (
                b.original - DAY if b.op == "<" else b.original
                for b in temporal
                if b.op in {"=", "<", "<="}
            ),
            default=None,
        )
    except (ValueError, TypeError, KeyError, OverflowError):
        return None


def _bound_max(statement, end, declared):
    """Preserve the MAX subquery and its predicates, evaluating it as of the delivery day."""
    if not isinstance(statement, ast.SelectStmt):
        return
    subquery = statement
    if not subquery.targetList or len(subquery.targetList) != 1:
        return
    expr = subquery.targetList[0].val
    if (
        not isinstance(expr, ast.FuncCall)
        or _last_name(expr.funcname) != "max"
        or not expr.args
        or len(expr.args) != 1
    ):
        return
    column = expr.args[0]
    if not _is_temporal(_column(column), declared):
        return
    guard = ast.A_Expr(
        kind=A_Expr_Kind.AEXPR_OP,
        name=(ast.String(sval="<="),),
        lexpr=column,
        rexpr=ast.A_Const(val=ast.String(sval=end.isoformat())),
    )
    subquery.whereClause = (
        ast.BoolExpr(boolop=BoolExprType.AND_EXPR, args=(subquery.whereClause, guard))
        if subquery.whereClause
        else guard
    )


def _day_offset(expr):
    if isinstance(expr, ast.SQLValueFunction) and expr.op == SQLValueFunctionOp.SVFOP_CURRENT_DATE:
        return 0
    if not isinstance(expr, ast.A_Expr) or not expr.name or expr.name[0].sval not in {"+", "-"}:
        return None
    base = _day_offset(expr.lexpr)
    offset = _offset(expr)
    return None if base is None or offset is None else base + offset


def _offset(expr) -> int | None:
    if not isinstance(expr, ast.A_Expr) or _last_name(expr.name) not in {"+", "-"}:
        return None
    right = expr.rexpr
    if (
        isinstance(right, ast.TypeCast)
        and right.typeName
        and _last_name(right.typeName.names) == "interval"
    ):
        right = right.arg
    if not isinstance(right, ast.A_Const):
        return None
    if isinstance(right.val, ast.Integer) and isinstance(right.val.ival, int):
        amount = right.val.ival
    elif (
        isinstance(right.val, ast.String)
        and isinstance(right.val.sval, str)
        and (match := re.fullmatch(r"([+-]?\d+)\s+days?", right.val.sval.strip(), re.I))
    ):
        amount = int(match[1])
    else:
        return None
    return amount if _last_name(expr.name) == "+" else -amount


def _dated_value(expr) -> tuple[ast.String, date, int] | None:
    """Locate the original date token and the whole-day offset applied to it by SQL."""
    if value := _literal(expr):
        return (*value, 0)
    offset = _offset(expr)
    if offset is None or not (base := _dated_value(expr.lexpr)):
        return None
    token, effective, previous = base
    return token, effective + timedelta(days=offset), previous + offset


class _CapLowerWindow(Visitor):
    """A lower-only calendar window must exclude facts after an historical delivery day."""

    def __init__(self, lower, end):
        self.lower = lower
        self.end = end

    def visit_A_Expr(self, ancestors, node):
        if id(node) in self.lower:
            self.lower.remove(id(node))
            column = node.lexpr if _column(node.lexpr) else node.rexpr
            cap = ast.A_Expr(
                kind=A_Expr_Kind.AEXPR_OP,
                name=(ast.String(sval="<="),),
                lexpr=column,
                rexpr=ast.A_Const(val=ast.String(sval=self.end.isoformat())),
            )
            return ast.BoolExpr(boolop=BoolExprType.AND_EXPR, args=(node, cap))


def _clock_day(tree, end, declared):
    edges = []
    for expr in tree:
        if not isinstance(expr, ast.A_Expr) or not _is_temporal(_column(expr.lexpr), declared):
            continue
        op = expr.name[0].sval if expr.name else ""
        if (
            expr.kind == A_Expr_Kind.AEXPR_BETWEEN
            and isinstance(expr.rexpr, tuple)
            and len(expr.rexpr) == 2
        ):
            upper = _day_offset(expr.rexpr[1])
        elif op in {"=", "<=", "<"}:
            upper = _day_offset(expr.rexpr)
        else:
            continue
        if upper is not None:
            edges.append(upper - (op == "<"))
    return end - timedelta(days=max(edges, default=0))


class _FreezeClock(Visitor):
    def __init__(self, day):
        self.day = day

    def visit_SQLValueFunction(self, ancestors, node):
        if node.op == SQLValueFunctionOp.SVFOP_CURRENT_DATE:
            return ast.TypeCast(
                arg=ast.A_Const(val=ast.String(sval=self.day.isoformat())),
                typeName=ast.TypeName(names=(ast.String(sval="date"),)),
            )


def refresh_sql(text, binding, start, end, original_end=None):
    canonical, _ = parse_read_sql(text)
    stmt = parse_sql(canonical)[0].stmt
    declared = binding.get("date_column")
    tree = list(nodes(stmt))
    bounds = [b for expr in tree for b in _bounds(expr, declared)]
    recognized = {id(b.literal) for b in bounds}
    for expr in tree:
        if isinstance(expr, ast.A_Const) and _literal(expr) and id(expr.val) not in recognized:
            raise UnboundRefreshWindow(
                "请将固定业务日期写成日期列的比较或 BETWEEN 区间后重新生成看板。"
            )
    if len({b.column for b in bounds}) > 1:
        raise UnboundRefreshWindow("查询包含多个日期口径，请把刷新窗口绑定到同一统计日期列。")
    upper = [
        b.original - DAY if b.op == "<" else b.original for b in bounds if b.op in ("=", "<", "<=")
    ]
    explicit_anchors = [b.original - timedelta(days=b.offset) for b in bounds if b.offset]
    anchor = max(upper, default=original_end or max(explicit_anchors, default=None))
    multiple_windows = len({b.original for b in bounds if b.op in ("=", "<", "<=")}) > 1
    for bound in bounds:
        if binding["kind"] == "snapshot_table" or multiple_windows:
            if anchor is None:
                raise UnboundRefreshWindow("截面缺少可定位的原始结束日期。")
            target = bound.original + (end - anchor)
        elif bound.op in (">", ">="):
            target = start - DAY if bound.op == ">" else start
        elif bound.op == "=" and start != end:
            predicate = bound.predicate
            column = predicate.lexpr if _column(predicate.lexpr) else predicate.rexpr
            predicate.kind = A_Expr_Kind.AEXPR_BETWEEN
            predicate.name = (ast.String(sval="BETWEEN"),)
            predicate.lexpr = column
            predicate.rexpr = tuple(
                ast.A_Const(val=ast.String(sval=d.isoformat())) for d in (start, end)
            )
            continue
        else:
            target = end + DAY if bound.op == "<" else end
        bound.literal.sval = (target - timedelta(days=bound.offset)).isoformat()
    if not upper:
        _CapLowerWindow({id(b.predicate) for b in bounds if b.op in (">", ">=")}, end)(stmt)
    for expr in tree:
        _bound_max(expr, end, declared)
    _FreezeClock(_clock_day(tree, end, declared))(stmt)
    # Admission is checked again after the narrow AST rewrite.
    return parse_read_sql(RawStream()(stmt))
