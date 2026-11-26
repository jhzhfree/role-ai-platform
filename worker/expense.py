"""Structured-invoice adapter. Keep currencies separate and return source locators."""
import json
import sys
from collections import Counter


def review(plan):
    totals = Counter()
    seen = set()
    issues = []
    fields = []
    for index, line in enumerate(plan["lines"], 1):
        invoice = line["invoice"].strip().upper()
        amount = int(line["amount_minor"])
        totals[line["currency"]] += amount
        if not invoice:
            issues.append({"line": index, "rule": "missing_invoice"})
        elif invoice in seen:
            issues.append({"line": index, "rule": "duplicate_invoice"})
        if line["currency"] != "CNY" or amount > 500000 or amount == 0:
            issues.append({"line": index, "rule": "finance_review_required"})
        seen.add(invoice)
        fields.append({**line, "invoice": invoice, "line": index})
    return {"policy": plan["policy"], "fields": fields, "exceptions": issues,
            "totals_minor": {k: str(v) for k, v in totals.items()}}


if __name__ == "__main__":
    json.dump(review(json.load(sys.stdin)), sys.stdout)

